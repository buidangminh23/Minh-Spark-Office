use crate::color::css;
use crate::document::{Document, Grouping};
use crate::element::ElementId;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::links::follow_text;
use crate::markers::Bullet;
use office_paint::Color;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerticalAlign {
    Top,
    Middle,
    Bottom,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TextChange {
    Bold(bool),
    Italic(bool),
    Underline(bool),
    Strike(bool),
    Color(Color),
    Highlight(Option<Color>),
    Font(String),
    Size(f64),
    Align(TextAlign),
    Vertical(VerticalAlign),
    LineHeight(f64),
    Bullets(Option<Bullet>),
    Indent(u32),
}

impl TextAlign {
    pub fn read(text: Option<&str>) -> Option<Self> {
        match text? {
            "left" => Some(Self::Left),
            "center" => Some(Self::Center),
            "right" => Some(Self::Right),
            "justify" => Some(Self::Justify),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Justify => "justify",
        }
    }
}

impl VerticalAlign {
    pub fn read(text: Option<&str>) -> Option<Self> {
        match text? {
            "top" => Some(Self::Top),
            "middle" => Some(Self::Middle),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Middle => "middle",
            Self::Bottom => "bottom",
        }
    }
}

impl TextChange {
    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Bold(on) => fields.set("fontWeight", if *on { "bold" } else { "normal" }),
            Self::Italic(on) => fields.set("fontStyle", if *on { "italic" } else { "normal" }),
            Self::Underline(on) => fields.set("textDecoration", if *on { "underline" } else { "none" }),
            Self::Strike(on) => {
                if fields.text("textDecoration").as_deref() == Some("line-through") {
                    fields.set("textDecoration", "none")?;
                }
                fields.set("strikethrough", on)
            }
            Self::Color(color) => fields.set("color", &css(*color)),
            Self::Highlight(Some(color)) => fields.set("highlight", &css(*color)),
            Self::Highlight(None) => {
                fields.remove("highlight");
                Ok(())
            }
            Self::Font(font) => fields.set("fontFamily", font),
            Self::Size(size) => fields.set_number("fontSize", *size),
            Self::Align(align) => fields.set("textAlign", align.name()),
            Self::Vertical(align) => fields.set("verticalAlign", align.name()),
            Self::LineHeight(height) => fields.set_number("lineHeight", *height),
            Self::Bullets(None) => fields.set("isBullet", &false),
            Self::Bullets(Some(bullet)) => {
                fields.set("isBullet", &true)?;
                fields.set("bulletStyle", bullet.id())
            }
            Self::Indent(level) => fields.set("indentLevel", level),
        }
    }
}

impl Document {
    pub fn set_text(&mut self, slide: usize, id: &ElementId, text: &str) -> Result<(), SlideError> {
        if !self.element(slide, id)?.holds_text() {
            return Err(SlideError::NotEditable);
        }
        self.edit(Grouping::Typing(id.clone()), slide, std::slice::from_ref(id), |element, fields| {
            follow_text(fields, &element.text(), text)?;
            fields.remove("field");
            fields.set("text", text)
        })
    }

    pub fn format_text(&mut self, slide: usize, ids: &[ElementId], change: &TextChange) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| if element.holds_text() { change.write(fields) } else { Ok(()) })
    }
}
