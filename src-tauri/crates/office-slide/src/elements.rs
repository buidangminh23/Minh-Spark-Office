use crate::color::css;
use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use crate::pictures::is_readable;
use crate::shapes::SHAPES;
use crate::words::WORD_ARTS;
use office_paint::Color;

const NEW_TEXT: &str = "Nhập nội dung văn bản tại đây";
const NEW_TEXT_SIZE: f64 = 24.0;
const WORD_ART_SIZE: f64 = 54.0;
const NEW_IMAGE_RADIUS: f64 = 8.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineStyle {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ElementChange {
    Fill(Option<Color>),
    Gradient(String),
    Outline(Option<Color>),
    OutlineWidth(f64),
    OutlineStyle(LineStyle),
    Opacity(f64),
    Rotation(f64),
    Shape(&'static str),
    Shadow(bool),
    FlipHorizontal,
    FlipVertical,
    Locked(bool),
    Hidden(bool),
    CornerRadius(f64),
}

pub(crate) fn placed(id: &str, kind: &str) -> Result<Fields, SlideError> {
    let mut fields = Fields::default();
    fields.set("id", &fresh(id))?;
    fields.set("type", kind)?;
    Ok(fields)
}

pub(crate) fn put_frame(fields: &mut Fields, [x, y, width, height]: [f64; 4]) -> Result<(), SlideError> {
    fields.set_number("x", x)?;
    fields.set_number("y", y)?;
    fields.set_number("width", width)?;
    fields.set_number("height", height)
}

fn set_both(fields: &mut Fields, first: (&str, &str), second: (&str, &str)) -> Result<(), SlideError> {
    fields.set(first.0, first.1)?;
    fields.set(second.0, second.1)
}

fn toggle(fields: &mut Fields, key: &str) -> Result<(), SlideError> {
    fields.set(key, &!fields.flag(key))
}

impl ElementChange {
    fn write(&self, element: &Element, fields: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Fill(Some(color)) if fields.text("type").as_deref() == Some("icon") => fields.set("fill", &css(*color)),
            Self::Outline(Some(color)) if fields.text("type").as_deref() == Some("ink") => fields.set("inkColor", &css(*color)),
            Self::Fill(_) | Self::Gradient(_) if element.kind != Kind::Shape => Ok(()),
            Self::Fill(None) => set_both(fields, ("fillType", "none"), ("fill", "transparent")),
            Self::Fill(Some(color)) => set_both(fields, ("fill", &css(*color)), ("fillType", "solid")),
            Self::Gradient(gradient) => set_both(fields, ("fillType", "gradient"), ("gradient", gradient)),
            Self::Outline(None) => fields.set("stroke", "transparent"),
            Self::Outline(Some(color)) => fields.set("stroke", &css(*color)),
            Self::OutlineWidth(width) => fields.set_number("strokeWidth", width.max(0.0)),
            Self::OutlineStyle(style) => fields.set("borderStyle", style.name()),
            Self::Opacity(opacity) => fields.set_number("opacity", opacity.clamp(0.0, 1.0)),
            Self::Rotation(degrees) => fields.set_number("rotation", degrees.rem_euclid(360.0)),
            Self::Shape(id) if element.kind == Kind::Shape => fields.set("shapeType", id),
            Self::Shape(_) => Ok(()),
            Self::Shadow(on) => fields.set("shapeShadow", on),
            Self::FlipHorizontal => toggle(fields, "flipH"),
            Self::FlipVertical => toggle(fields, "flipV"),
            Self::Locked(on) => fields.set("locked", on),
            Self::Hidden(on) => fields.set("hidden", on),
            Self::CornerRadius(radius) => fields.set_number("borderRadius", radius.max(0.0)),
        }
    }
}

impl LineStyle {
    fn name(self) -> &'static str {
        match self {
            Self::Solid => "solid",
            Self::Dashed => "dashed",
            Self::Dotted => "dotted",
        }
    }
}

impl Document {
    pub(crate) fn add(&mut self, slide: usize, fields: Fields) -> Result<ElementId, SlideError> {
        let element = Element::new(fields)?;
        let id = element.id.clone();
        self.insert(slide, vec![element.into()])?;
        Ok(id)
    }

    pub fn add_text(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let look = self.look();
        let mut fields = placed("el-text", "text")?;
        put_frame(&mut fields, [25.0, 35.0, 50.0, 20.0])?;
        fields.set("text", NEW_TEXT)?;
        fields.set_number("fontSize", NEW_TEXT_SIZE)?;
        fields.set("fontFamily", &look.body_font)?;
        fields.set("color", &look.text)?;
        fields.set("textAlign", "left")?;
        self.add(slide, fields)
    }

    pub fn add_word_art(&mut self, slide: usize, index: usize) -> Result<ElementId, SlideError> {
        let look = self.look();
        let mut fields = placed("text", "text")?;
        put_frame(&mut fields, [15.0, 38.0, 70.0, 22.0])?;
        let named = [("text", "Nhập chữ nghệ thuật tại đây"), ("fontFamily", &look.title_font), ("color", &look.text), ("textAlign", "center"), ("verticalAlign", "middle"), ("name", "WordArt")];
        for (key, value) in named {
            fields.set(key, value)?;
        }
        fields.set_number("fontSize", WORD_ART_SIZE)?;
        if let Some(art) = WORD_ARTS.get(index) {
            art.write(&mut fields)?;
        }
        self.add(slide, fields)
    }

    pub fn add_shape(&mut self, slide: usize, shape: &str) -> Result<ElementId, SlideError> {
        let known = SHAPES.iter().find(|known| known.id == shape).ok_or_else(|| SlideError::Content(format!("unknown shape {shape}")))?;
        let look = self.look();
        let mut fields = placed("el-shape", "shape")?;
        fields.set("shapeType", known.id)?;
        put_frame(&mut fields, [35.0, 30.0, 30.0, 30.0])?;
        fields.set("fill", &look.primary)?;
        fields.set("stroke", &look.primary)?;
        fields.set_number("strokeWidth", 1.0)?;
        self.add(slide, fields)
    }

    pub fn add_image(&mut self, slide: usize, data_url: &str) -> Result<ElementId, SlideError> {
        if !is_readable(data_url) {
            return Err(SlideError::Content("the picture cannot be read".to_owned()));
        }
        let mut fields = placed("el-img", "image")?;
        fields.set("src", data_url)?;
        put_frame(&mut fields, [20.0, 20.0, 60.0, 60.0])?;
        fields.set_number("borderRadius", NEW_IMAGE_RADIUS)?;
        self.add(slide, fields)
    }

    pub fn change(&mut self, slide: usize, ids: &[ElementId], change: &ElementChange) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| change.write(element, fields))
    }
}
