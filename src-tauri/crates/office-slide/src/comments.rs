use crate::document::{Document, Grouping};
use crate::element::ElementId;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use chrono::{DateTime, Local};

const COMMENTS: &str = "comments";
const REPLIES: &str = "replies";
const MARKER_STEP: f64 = 4.0;
const MARKERS_PER_ROW: usize = 20;
const EDGE: f64 = 2.0;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Remark {
    pub id: String,
    pub author: String,
    pub text: String,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Comment {
    pub remark: Remark,
    pub element: Option<String>,
    pub is_done: bool,
    pub replies: Vec<Remark>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommentChange {
    Text(String),
    Done(bool),
    Reply { author: String, text: String },
    Remove,
}

fn moment(millis: f64) -> String {
    DateTime::from_timestamp_millis(millis as i64).map(|moment| moment.with_timezone(&Local).format("%H:%M %d/%m/%Y").to_string()).unwrap_or_default()
}

fn remark(fields: &Fields) -> Option<Remark> {
    Some(Remark { id: fields.text("id")?, author: fields.text("author").unwrap_or_default(), text: fields.text("text").unwrap_or_default(), at: fields.number("createdAt").map(moment).unwrap_or_default() })
}

fn written(prefix: &str, author: &str, text: &str) -> Result<Fields, SlideError> {
    let mut fields = Fields::default();
    fields.set("id", &fresh(prefix))?;
    fields.set("author", author)?;
    fields.set("text", text)?;
    fields.set("createdAt", &Local::now().timestamp_millis())?;
    Ok(fields)
}

fn replies(fields: &Fields) -> Vec<Fields> {
    fields.get(REPLIES).unwrap_or_default()
}

fn is_named(fields: &Fields, id: &str) -> bool {
    fields.text("id").as_deref() == Some(id)
}

fn changed(list: Vec<Fields>, id: &str, change: &CommentChange) -> Result<Vec<Fields>, SlideError> {
    let mut kept = Vec::with_capacity(list.len());
    for mut comment in list {
        if is_named(&comment, id) {
            match change {
                CommentChange::Remove => continue,
                CommentChange::Text(text) => comment.set("text", text)?,
                CommentChange::Done(done) => comment.set("resolved", done)?,
                CommentChange::Reply { author, text } => {
                    let mut replies = replies(&comment);
                    replies.push(written("rp", author, text)?);
                    comment.set(REPLIES, &replies)?;
                }
            }
        } else if comment.raw(REPLIES).is_some() && replies(&comment).iter().any(|reply| is_named(reply, id)) {
            let replies = changed(replies(&comment), id, change)?;
            comment.set(REPLIES, &replies)?;
        }
        kept.push(comment);
    }
    Ok(kept)
}

impl Document {
    fn comment_fields(&self, slide: usize) -> Vec<Fields> {
        self.slides.get(slide).and_then(|slide| slide.fields.get(COMMENTS)).unwrap_or_default()
    }

    pub fn comments(&self, slide: usize) -> Vec<Comment> {
        let read = |fields: &Fields| Some(Comment { remark: remark(fields)?, element: fields.text("elementId"), is_done: fields.flag("resolved"), replies: replies(fields).iter().filter_map(remark).collect() });
        self.comment_fields(slide).iter().filter_map(read).collect()
    }

    pub fn comment_count(&self, slide: usize) -> usize {
        self.slides.get(slide).filter(|slide| slide.fields.raw(COMMENTS).is_some()).map_or(0, |_| self.comment_fields(slide).len())
    }

    fn put_comments(&mut self, slide: usize, comments: &[Fields]) -> Result<(), SlideError> {
        let mut changed = self.slide(slide)?.as_ref().clone();
        changed.fields.set(COMMENTS, comments)?;
        self.replace_slide(Grouping::Alone, slide, Vec::new(), changed)
    }

    pub fn add_comment(&mut self, slide: usize, target: Option<&ElementId>, (author, text): (&str, &str)) -> Result<(), SlideError> {
        let mut comments = self.comment_fields(slide);
        let element = target.and_then(|id| self.element(slide, id).ok());
        let same = comments.iter().filter(|comment| comment.text("elementId") == element.map(|element| element.id.to_string())).count();
        let shift = (same % MARKERS_PER_ROW) as f64 * MARKER_STEP;
        let mut comment = written("cm", author, text)?;
        let mut position = Fields::default();
        let (x, y) = element.map_or((EDGE + shift, EDGE), |element| (element.frame().width - shift, 0.0));
        position.set_number("x", x)?;
        position.set_number("y", y)?;
        if let Some(element) = element {
            comment.set("elementId", &element.id.to_string())?;
        }
        comment.set("position", &position)?;
        comment.set("read", &true)?;
        comments.push(comment);
        self.put_comments(slide, &comments)
    }

    pub fn change_comment(&mut self, slide: usize, id: &str, change: &CommentChange) -> Result<(), SlideError> {
        let comments = changed(self.comment_fields(slide), id, change)?;
        self.put_comments(slide, &comments)
    }
}
