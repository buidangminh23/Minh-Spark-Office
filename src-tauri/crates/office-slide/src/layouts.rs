use crate::element::Element;
use crate::error::SlideError;
use crate::fields::{raw, Fields};
use crate::ids::stamp;
use crate::layout_table::template;
use crate::ranges::MARKS;
use crate::slide::Slide;
use crate::themes::Look;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    Title,
    TitleContent,
    Section,
    TwoContent,
    Comparison,
    TitleOnly,
    Blank,
    ContentCaption,
    PictureCaption,
}

impl Layout {
    pub const ALL: [Self; 9] = [Self::Title, Self::TitleContent, Self::Section, Self::TwoContent, Self::Comparison, Self::TitleOnly, Self::Blank, Self::ContentCaption, Self::PictureCaption];

    pub fn name(self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::TitleContent => "title-content",
            Self::Section => "section",
            Self::TwoContent => "two-content",
            Self::Comparison => "comparison",
            Self::TitleOnly => "title-only",
            Self::Blank => "blank",
            Self::ContentCaption => "content-caption",
            Self::PictureCaption => "picture-caption",
        }
    }
}

fn inside_quotes(text: &str) -> Result<String, SlideError> {
    let quoted = serde_json::to_string(text)?;
    Ok(quoted[1..quoted.len() - 1].to_owned())
}

pub fn slide_of(layout: Layout, number: usize, look: &Look) -> Result<Slide, SlideError> {
    let tokens = [
        ("@stamp", stamp()),
        ("@number", number.to_string()),
        ("@primary", inside_quotes(&look.primary)?),
        ("@accent", inside_quotes(&look.accent)?),
        ("@background", inside_quotes(&look.background)?),
        ("@card", inside_quotes(&look.card)?),
        ("@title", inside_quotes(&look.title)?),
        ("@text", inside_quotes(&look.text)?),
        ("@heading-font", inside_quotes(&look.title_font)?),
        ("@body-font", inside_quotes(&look.body_font)?),
    ];
    Slide::parse(&tokens.iter().fold(template(layout).to_owned(), |json, (token, value)| json.replace(token, value)))
}

pub fn restyled(slide: &Slide, from: &Look, to: &Look) -> Result<Slide, SlideError> {
    let mut slide = slide.clone();
    if let Some(mut background) = slide.fields.get::<Fields>("background").filter(|background| background.text("type").as_deref() == Some("solid")) {
        recolor(&mut background, "value", from, to)?;
        slide.fields.put("background", raw(&background)?);
    }
    for element in &mut slide.elements {
        *element = restyled_element(element, from, to)?.into();
    }
    Ok(slide)
}

fn recolor(fields: &mut Fields, key: &str, from: &Look, to: &Look) -> Result<(), SlideError> {
    match fields.text(key).and_then(|color| from.recolored(to, &color)) {
        Some(color) => fields.set(key, &color),
        None => Ok(()),
    }
}

fn restyled_marks(fields: &mut Fields, from: &Look, to: &Look) -> Result<(), SlideError> {
    let Some(mut marks) = fields.get::<Vec<Option<Fields>>>(MARKS).filter(|marks| !marks.is_empty()) else { return Ok(()) };
    let normal = |font: &str| font.trim().to_lowercase();
    for mark in marks.iter_mut().flatten() {
        recolor(mark, "color", from, to)?;
        let face = mark.text("fontFamily").map(|font| normal(&font));
        if face == Some(normal(&from.body_font)) {
            mark.set("fontFamily", &to.body_font)?;
        } else if face == Some(normal(&from.title_font)) {
            mark.set("fontFamily", &to.title_font)?;
        }
    }
    fields.set(MARKS, &marks)
}

fn restyled_element(element: &Element, from: &Look, to: &Look) -> Result<Element, SlideError> {
    let mut fields = element.fields.clone();
    for key in ["color", "fill", "stroke", "tableHeaderColor"] {
        recolor(&mut fields, key, from, to)?;
    }
    if fields.text("type").as_deref() == Some("text") || fields.text("text").is_some() {
        let normal = |font: &str| font.trim().to_lowercase();
        let own = fields.text("fontFamily").map(|font| normal(&font));
        if own.is_none_or(|own| own == normal(&from.title_font) || own == normal(&from.body_font)) {
            let font = if fields.flag("isTitle") { &to.title_font } else { &to.body_font };
            fields.set("fontFamily", font)?;
        }
    }
    restyled_marks(&mut fields, from, to)?;
    Element::new(fields)
}
