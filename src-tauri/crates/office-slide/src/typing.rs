use crate::color::css;
use crate::document::{Document, Grouping};
use crate::element::ElementId;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::links::follow_text;
use crate::markers::Bullet;
use crate::ranges::{change_between, follow_change};
use crate::runs::Caps;
use crate::turn::Direction;
use crate::words::{TextCase, WORD_ARTS};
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
    Numbering(&'static str),
    Outline(Option<Color>),
    Glow(Option<Color>),
    Indent(u32),
    Caps(Caps),
    Columns(u32),
    Direction(Option<Direction>),
    Spacing(f64),
    Shadow(bool),
    WordArt(usize),
    Case(TextCase),
    Raise(f64),
    Padding(f64),
    Clear,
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

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Justify => "justify",
        }
    }
}

impl VerticalAlign {
    pub fn share(self) -> f32 {
        match self {
            Self::Top => 0.0,
            Self::Middle => 0.5,
            Self::Bottom => 1.0,
        }
    }

    pub fn read(text: Option<&str>) -> Option<Self> {
        match text? {
            "top" => Some(Self::Top),
            "middle" => Some(Self::Middle),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Middle => "middle",
            Self::Bottom => "bottom",
        }
    }
}

fn put_or_remove(fields: &mut Fields, key: &str, value: Option<&str>) -> Result<(), SlideError> {
    match value {
        Some(value) => fields.set(key, value),
        None => {
            fields.remove(key);
            Ok(())
        }
    }
}

fn clear(fields: &mut Fields) -> Result<(), SlideError> {
    for key in ["highlight", "letterSpacing", "wordArt", "textOutline", "textGradient", "textGlow", "textCaps"] {
        fields.remove(key);
    }
    for (key, value) in [("fontWeight", "normal"), ("fontStyle", "normal"), ("textDecoration", "none")] {
        fields.set(key, value)?;
    }
    fields.set("strikethrough", &false)?;
    fields.set("textShadow", &false)
}

fn put_strike(fields: &mut Fields, on: bool) -> Result<(), SlideError> {
    if fields.text("textDecoration").as_deref() == Some("line-through") {
        fields.set("textDecoration", "none")?;
    }
    fields.set("strikethrough", &on)
}

impl TextChange {
    pub(crate) fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Bold(on) => fields.set("fontWeight", if *on { "bold" } else { "normal" }),
            Self::Italic(on) => fields.set("fontStyle", if *on { "italic" } else { "normal" }),
            Self::Underline(on) => fields.set("textDecoration", if *on { "underline" } else { "none" }),
            Self::Strike(on) => put_strike(fields, *on),
            Self::Color(color) => {
                fields.remove("textGradient");
                fields.set("color", &css(*color))
            }
            Self::Highlight(color) => put_or_remove(fields, "highlight", color.map(css).as_deref()),
            Self::Font(font) => fields.set("fontFamily", font),
            Self::Size(size) => fields.set_number("fontSize", *size),
            _ => self.write_block(fields),
        }
    }

    fn write_block(&self, fields: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Align(align) => fields.set("textAlign", align.name()),
            Self::Vertical(align) => fields.set("verticalAlign", align.name()),
            Self::LineHeight(height) => fields.set_number("lineHeight", *height),
            Self::Bullets(None) => fields.set("isBullet", &false),
            Self::Bullets(Some(bullet)) => {
                fields.set("isBullet", &true)?;
                fields.set("bulletStyle", bullet.id())
            }
            Self::Numbering(format) => {
                fields.set("isBullet", &true)?;
                fields.set("bulletStyle", Bullet::Number.id())?;
                fields.set("fieldFormat", format)
            }
            Self::Outline(color) => put_or_remove(fields, "textOutline", color.map(css).as_deref()),
            Self::Glow(color) => put_or_remove(fields, "textGlow", color.map(css).as_deref()),
            Self::Indent(level) => fields.set("indentLevel", level),
            Self::Caps(caps) => put_or_remove(fields, "textCaps", caps.name()),
            Self::Columns(columns) => fields.set("textColumns", &(*columns).max(1)),
            Self::Direction(direction) => fields.set("textDirection", direction.map_or("horizontal", Direction::name)),
            Self::Spacing(spacing) => fields.set_number("letterSpacing", *spacing),
            Self::Shadow(on) => fields.set("textShadow", on),
            Self::WordArt(index) => WORD_ARTS.get(*index).map_or(Ok(()), |art| art.write(fields)),
            Self::Padding(padding) => fields.set_number("padding", padding.max(0.0)),
            Self::Clear => clear(fields),
            _ => Ok(()),
        }
    }
}

impl Document {
    pub fn set_text(&mut self, slide: usize, id: &ElementId, text: &str) -> Result<(), SlideError> {
        if !self.element(slide, id)?.holds_text() {
            return Err(SlideError::NotEditable);
        }
        self.edit(Grouping::Typing(id.clone()), slide, std::slice::from_ref(id), |element, fields| {
            let before = element.text();
            follow_text(fields, &before, text)?;
            follow_change(fields, &before, text, &change_between(&before, text))?;
            fields.remove("field");
            fields.set("text", text)
        })
    }
}
