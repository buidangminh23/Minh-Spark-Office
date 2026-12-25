use crate::document::{Document, Grouping};
use crate::element::{Element, Frame, Kind};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use crate::slide::Slide;
use std::sync::Arc;

const MEDIA_GAP: f64 = 2.0;
const TITLE_SIZE: f64 = 28.0;
const LEFT_OVER: &str = r##"{"id":"body","type":"text","x":8,"y":82,"width":84,"height":14,"fontSize":14,"color":"#334155","textAlign":"center"}"##;

pub enum Words {
    Own,
    Title,
    Body(usize, &'static str),
}

pub struct Part {
    pub words: Words,
    pub json: &'static str,
}

pub struct MediaPlace {
    pub frame: Frame,
    pub over: usize,
}

pub struct Idea {
    pub title: &'static str,
    pub category: &'static str,
    pub(crate) background: &'static str,
    pub(crate) media: Option<MediaPlace>,
    pub(crate) parts: &'static [Part],
}

struct Content {
    title: Option<String>,
    bodies: Vec<String>,
    decor: Vec<Arc<Element>>,
    media: Vec<Arc<Element>>,
}

impl Content {
    fn of(slide: &Slide) -> Self {
        let (texts, media): (Vec<_>, Vec<_>) = slide.elements.iter().cloned().partition(|element| matches!(element.kind, Kind::Text | Kind::Shape));
        let (written, decor): (Vec<_>, Vec<_>) = texts.into_iter().partition(|element| !element.text().trim().is_empty());
        let is_large = |element: &Arc<Element>| element.fields.number("fontSize").is_some_and(|size| size >= TITLE_SIZE);
        let heading = written.iter().position(|element| element.fields.flag("isTitle")).or_else(|| written.iter().position(is_large)).unwrap_or_default();
        let bodies = written.iter().enumerate().filter(|(index, _)| *index != heading).map(|(_, element)| element.text().trim().to_owned()).collect();
        Self { title: written.get(heading).map(|element| element.text()), bodies, decor, media }
    }

    fn words_for(&self, words: &Words, own: String) -> String {
        match words {
            Words::Own => own,
            Words::Title => self.title.clone().unwrap_or(own),
            Words::Body(index, lead) => format!("{lead}{}", self.bodies.get(*index).unwrap_or(&own)),
        }
    }

    fn part(&self, part: &Part) -> Result<Fields, SlideError> {
        let mut fields = Fields::parse(part.json)?;
        if let Some(own) = fields.text("text") {
            fields.set("text", &self.words_for(&part.words, own))?;
        }
        with_fresh_id(fields)
    }

    fn keep_words(&self, parts: &mut Vec<Fields>) -> Result<(), SlideError> {
        let carries = |fields: &Fields, words: &String| fields.text("text").is_some_and(|text| text == *words || text.ends_with(&format!("\n{words}")));
        let hosts = parts.get(1..).unwrap_or_default();
        let missing: Vec<&str> = self.bodies.iter().filter(|words| !hosts.iter().any(|host| carries(host, words))).map(String::as_str).collect();
        if missing.is_empty() {
            return Ok(());
        }
        let host = hosts.iter().rposition(|host| self.bodies.iter().any(|words| carries(host, words)));
        let Some(host) = host.and_then(|index| parts.get_mut(index + 1)) else {
            let mut extra = with_fresh_id(Fields::parse(LEFT_OVER)?)?;
            extra.set("text", &missing.join("\n"))?;
            parts.push(extra);
            return Ok(());
        };
        let text = [host.text("text").unwrap_or_default(), missing.join("\n")].join("\n");
        host.set("text", &text)
    }
}

fn with_fresh_id(mut fields: Fields) -> Result<Fields, SlideError> {
    let id = fresh(&fields.text("id").unwrap_or_default());
    fields.set("id", &id)?;
    Ok(fields)
}

fn fitted(media: &[Arc<Element>], place: Frame) -> Result<Vec<Arc<Element>>, SlideError> {
    let cell = (place.height - MEDIA_GAP * (media.len() as f64 - 1.0)) / media.len() as f64;
    let fit = |(index, element): (usize, &Arc<Element>)| {
        let frame = element.frame();
        let ratio = if frame.width > 0.0 && frame.height > 0.0 { frame.width / frame.height } else { 1.0 };
        let width = place.width.min(cell * ratio);
        let height = width / ratio;
        let mut fields = element.fields.clone();
        fields.set_number("x", place.x + (place.width - width) / 2.0)?;
        fields.set_number("y", place.y + index as f64 * (cell + MEDIA_GAP) + (cell - height) / 2.0)?;
        fields.set_number("width", width)?;
        fields.set_number("height", height)?;
        Ok(Element::new(fields)?.into())
    };
    media.iter().enumerate().map(fit).collect()
}

impl Idea {
    pub fn is_open_to(slide: &Slide) -> bool {
        has_media(slide)
    }

    pub fn holds_media(&self, slide: &Slide) -> bool {
        self.media.is_some() && has_media(slide)
    }

    pub fn applied_to(&self, slide: &Slide) -> Result<Slide, SlideError> {
        let content = Content::of(slide);
        let place = self.media.as_ref().filter(|_| !content.media.is_empty());
        let kept = self.parts.iter().enumerate().filter(|(index, _)| place.is_none_or(|place| place.over != *index));
        let mut parts = kept.map(|(_, part)| content.part(part)).collect::<Result<Vec<_>, _>>()?;
        content.keep_words(&mut parts)?;
        let media = match place {
            Some(place) => fitted(&content.media, place.frame)?,
            None => content.media,
        };
        let mut designed = slide.clone();
        designed.elements = parts.into_iter().map(|fields| Element::new(fields).map(Arc::new)).collect::<Result<_, _>>()?;
        designed.elements.extend(content.decor.into_iter().chain(media));
        let mut background = Fields::default();
        background.set("type", "solid")?;
        background.set("value", self.background)?;
        designed.fields.set("background", &background)?;
        Ok(designed)
    }
}

pub(crate) fn has_media(slide: &Slide) -> bool {
    slide.elements.iter().any(|element| !matches!(element.kind, Kind::Text | Kind::Shape))
}

impl Document {
    pub fn sample_of(&self, slide: Slide) -> Self {
        Self::with(Fields::default(), self.deck.clone(), vec![slide.into()])
    }

    pub fn redesign(&mut self, index: usize, slide: Slide) -> Result<(), SlideError> {
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }
}
