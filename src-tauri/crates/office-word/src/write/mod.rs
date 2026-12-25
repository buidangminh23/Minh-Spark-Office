mod attrs;
mod blocks;
mod build;
mod comments;
mod contents;
mod drawing;
mod formula;
mod frame;
mod heading;
mod hosting;
mod image;
mod inline;
mod keep;
mod labels;
mod links;
mod list;
mod media;
mod notes;
mod numbers;
mod order;
mod outline;
mod para;
mod parts;
mod region;
mod run;
mod section;
mod shape;
mod sources;
mod style;
mod table;
mod watermark;

use crate::error::WordError;
use crate::json::content;
use crate::xml::Element;
use attrs::Attrs;
use links::Links;
use media::Media;
use notes::Shelf;
use numbers::Numbers;
use outline::{text_of, Outline};
use parts::{rooted, Files, EXTENDED_LINK};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};
use style::Sheet;

pub struct Writer<'a> {
    page: Attrs<'a>,
    title: &'a str,
    now: i64,
    words: usize,
    links: Links,
    media: Media,
    files: Files,
    numbers: Numbers,
    headings: heading::Plan,
    sheet: Sheet,
    feet: Shelf,
    ends: Shelf,
    comments: comments::Notes<'a>,
    outline: Outline,
    drawings: usize,
    bookmarks: usize,
    revisions: usize,
    equations: usize,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64)
}

impl<'a> Writer<'a> {
    fn fresh(document: &'a Value, title: &'a str) -> Self {
        let story = &document["json"];
        Self {
            page: Attrs(&document["page"]),
            title,
            now: now(),
            words: text_of(story).split_whitespace().count(),
            links: Links::default(),
            media: Media::default(),
            files: Files::default(),
            numbers: Numbers::after(0, 0),
            headings: heading::Plan::default(),
            sheet: Sheet::fresh(),
            feet: Shelf::new("footnote", 0),
            ends: Shelf::new("endnote", 0),
            comments: comments::Notes::of(&document["comments"], 0),
            outline: Outline::of(story),
            drawings: 0,
            bookmarks: 0,
            revisions: 0,
            equations: 0,
        }
    }

    pub fn drawing_id(&mut self) -> usize {
        self.drawings += 1;
        self.drawings
    }

    pub fn style_id(&mut self, key: &str) -> String {
        self.sheet.id_of(key)
    }

    fn part(&mut self, name: &str, root: Element) {
        self.links.add(name, &format!("{name}.xml"));
        self.files.add(name, root, None);
    }

    fn settle_comments(&mut self, body: &mut Element) {
        if !self.comments.is_empty() {
            let styles = (self.style_id("CommentReference"), self.style_id("CommentText"));
            self.comments.settle(body, styles);
        }
    }

    fn annotate(&mut self, documents: (Element, Element)) {
        self.part("comments", documents.0);
        self.links.typed(EXTENDED_LINK, "commentsExtended.xml");
        self.files.add("commentsExtended", documents.1, None);
    }

    fn shelves(&mut self) -> [Shelf; 2] {
        [std::mem::replace(&mut self.feet, Shelf::new("footnote", 0)), std::mem::replace(&mut self.ends, Shelf::new("endnote", 0))]
    }

    fn finish(mut self, story: &Value) -> Result<Vec<u8>, WordError> {
        let mut body = self.body(content(story));
        self.settle_comments(&mut body);
        if let Some(documents) = self.comments.documents(self.now) {
            self.annotate(documents);
        }
        let noted = (!self.feet.notes.is_empty(), !self.ends.notes.is_empty());
        for shelf in self.shelves() {
            if !shelf.notes.is_empty() {
                self.part(&format!("{}s", shelf.kind), shelf.document());
            }
        }
        let numbering = self.numbers.parts();
        if !numbering.1.is_empty() {
            self.part("numbering", parts::numbering(numbering));
        }
        self.part("styles", self.sheet.document(self.page));
        self.part("settings", parts::settings(self.page, noted));
        let color = keep::background(self.page);
        let root = rooted("w:document").holding_all(color).holding(body);
        self.files.add("document", root, Some(self.links));
        parts::package(self.files, self.media.into_files(), &parts::core(self.page, self.title, self.now))
    }
}

pub fn write(document: &[u8], title: &str, original: Option<&[u8]>) -> Result<Vec<u8>, WordError> {
    let document: Value = serde_json::from_slice(document)?;
    if let Some(original) = original {
        if let Some(bytes) = keep::updated(&document, title, original)? {
            return Ok(bytes);
        }
    }
    Writer::fresh(&document, title).finish(&document["json"])
}
