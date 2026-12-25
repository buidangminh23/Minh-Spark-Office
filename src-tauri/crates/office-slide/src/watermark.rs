use crate::color::css;
use crate::document::Document;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::pictures::is_readable;
use office_paint::Color;

const KEY: &str = "watermark";
const SIZES: (f64, f64) = (8.0, 400.0);
const OPACITIES: (f64, f64) = (0.02, 1.0);
const OLD_COLOR: &str = "#64748B";
const OLD_SIZE: f64 = 48.0;
const OLD_FONT: &str = "Segoe UI";
const OLD_OPACITY: f64 = 0.15;
const INK: Color = Color::rgb(71, 85, 105);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Mark {
    Text(String),
    Picture(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Watermark {
    pub mark: Mark,
    pub color: Color,
    pub size: f64,
    pub font: String,
    pub is_level: bool,
    pub opacity: f64,
}

impl Default for Watermark {
    fn default() -> Self {
        Self { mark: Mark::Text("BẢN NHÁP".to_owned()), color: INK, size: 64.0, font: "Arial".to_owned(), is_level: false, opacity: 0.2 }
    }
}

impl Watermark {
    fn of(fields: &Fields) -> Self {
        let color = fields.text("color").unwrap_or_else(|| OLD_COLOR.to_owned());
        let picture = fields.text("image").filter(|_| fields.text("kind").as_deref() == Some("image"));
        Self {
            mark: picture.map_or_else(|| Mark::Text(fields.text("text").unwrap_or_default()), Mark::Picture),
            color: crate::color::color(&color).unwrap_or(INK),
            size: fields.number("size").unwrap_or(OLD_SIZE),
            font: fields.text("font").unwrap_or_else(|| OLD_FONT.to_owned()),
            is_level: fields.text("layout").as_deref() == Some("horizontal"),
            opacity: fields.number("opacity").unwrap_or(OLD_OPACITY),
        }
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        for key in ["image", "color", "size", "font"] {
            fields.remove(key);
        }
        fields.set("enabled", &true)?;
        match &self.mark {
            Mark::Text(text) => {
                fields.set("kind", "text")?;
                fields.set("text", text.trim())?;
                fields.set("color", &css(self.color))?;
                fields.set_number("size", self.size.round().clamp(SIZES.0, SIZES.1))?;
                fields.set("font", &self.font)?;
            }
            Mark::Picture(url) => {
                fields.set("kind", "image")?;
                fields.set("text", "")?;
                fields.set("image", url)?;
            }
        }
        fields.set("layout", if self.is_level { "horizontal" } else { "diagonal" })?;
        fields.set_number("opacity", self.opacity.clamp(OPACITIES.0, OPACITIES.1))
    }

    fn is_usable(&self) -> bool {
        match &self.mark {
            Mark::Text(text) => !text.trim().is_empty(),
            Mark::Picture(url) => is_readable(url),
        }
    }
}

impl Document {
    pub fn watermark(&self) -> Option<Watermark> {
        self.deck.get::<Fields>(KEY).filter(|fields| fields.flag("enabled")).map(|fields| Watermark::of(&fields))
    }

    pub fn set_watermark(&mut self, wanted: Option<&Watermark>) -> Result<(), SlideError> {
        let known = self.deck.get::<Fields>(KEY);
        let mut fields = known.clone().unwrap_or_default();
        match wanted {
            Some(wanted) if !wanted.is_usable() => return Err(SlideError::Content("the watermark is empty or cannot be read".to_owned())),
            Some(wanted) => wanted.write(&mut fields)?,
            None if known.is_none() => return Ok(()),
            None => fields.set("enabled", &false)?,
        }
        self.edit_deck(|deck| deck.set(KEY, &fields))
    }
}
