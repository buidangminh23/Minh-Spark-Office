use crate::markers::Bullet;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::shapes::{shape, CUSTOM};
use serde::{Serialize, Serializer};
use std::sync::Arc;

pub type ElementId = Arc<str>;

pub const DEFAULT_STACK: f64 = 10.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Shape,
    Image,
    Table,
    Other,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    pub fn right(&self) -> f64 {
        self.x + self.width
    }

    pub fn bottom(&self) -> f64 {
        self.y + self.height
    }

    pub fn touches(&self, other: &Self) -> bool {
        self.x < other.right() && self.right() > other.x && self.y < other.bottom() && self.bottom() > other.y
    }

    pub fn around(frames: impl IntoIterator<Item = Self>) -> Option<Self> {
        frames.into_iter().reduce(|one, two| {
            let (x, y) = (one.x.min(two.x), one.y.min(two.y));
            Self { x, y, width: one.right().max(two.right()) - x, height: one.bottom().max(two.bottom()) - y }
        })
    }
}

#[derive(Clone, Debug)]
pub struct Element {
    pub fields: Fields,
    pub id: ElementId,
    pub kind: Kind,
}

impl Element {
    pub fn new(fields: Fields) -> Result<Self, SlideError> {
        let id = fields.get::<String>("id").ok_or_else(|| SlideError::Content("an element without an id".to_owned()))?;
        let kind = match fields.text("type").as_deref() {
            Some("text") => Kind::Text,
            Some("shape") => Kind::Shape,
            Some("image") => Kind::Image,
            Some("table") => Kind::Table,
            _ => Kind::Other,
        };
        Ok(Self { fields, id: id.into(), kind })
    }

    pub fn frame(&self) -> Frame {
        let number = |key: &str| self.fields.number(key).unwrap_or(0.0);
        Frame { x: number("x"), y: number("y"), width: number("width"), height: number("height") }
    }

    pub fn rotation(&self) -> f64 {
        self.fields.number("rotation").unwrap_or(0.0)
    }

    pub fn opacity(&self) -> f64 {
        self.fields.number("opacity").unwrap_or(1.0).clamp(0.0, 1.0)
    }

    pub fn stack(&self) -> f64 {
        self.fields.number("zIndex").unwrap_or(DEFAULT_STACK)
    }

    pub fn is_hidden(&self) -> bool {
        self.fields.flag("hidden")
    }

    pub fn is_locked(&self) -> bool {
        self.fields.flag("locked")
    }

    pub fn group(&self) -> Option<String> {
        self.fields.text("groupId")
    }

    pub fn text(&self) -> String {
        self.fields.get("text").unwrap_or_default()
    }

    pub fn shape_id(&self) -> Option<String> {
        self.fields.text("shapeType")
    }

    pub fn is_line(&self) -> bool {
        let id = self.shape_id();
        self.kind == Kind::Shape && id.as_deref() != Some(CUSTOM) && shape(id.as_deref()).line.is_some()
    }

    pub fn bullet(&self) -> Option<Bullet> {
        self.fields.flag("isBullet").then(|| Bullet::read(self.fields.text("bulletStyle").as_deref()))
    }

    pub fn indent(&self) -> u32 {
        self.fields.number("indentLevel").unwrap_or(0.0) as u32
    }

    pub fn line_height(&self) -> Option<f64> {
        self.fields.number("lineHeight").filter(|height| *height > 0.0)
    }

    pub fn has_shadow(&self) -> bool {
        self.fields.flag("shapeShadow")
    }

    pub fn holds_text(&self) -> bool {
        self.kind == Kind::Text || (self.kind == Kind::Shape && !self.is_line())
    }
}

impl Serialize for Element {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.fields.serialize(serializer)
    }
}
