use crate::dates::date_text;
use crate::document::{Document, Grouping};
use crate::element::{ElementId, Kind};
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use crate::fields::Fields;
use chrono::Local;

pub const DATE_FORMATS: [&str; 9] = ["dd/MM/yyyy", "d/M/yy", "EEEE, dd MMMM yyyy", "dd MMMM yyyy", "MMMM yyyy", "yyyy-MM-dd", "HH:mm", "dd/MM/yyyy HH:mm", "HH:mm:ss"];
const SMALL_TEXT: f64 = 14.0;
const SYMBOL_TEXT: f64 = 40.0;
const SLIDE_NUMBER: &str = "slide-number";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Media {
    Video,
    Audio,
}

pub fn today(format: &str) -> String {
    date_text(&Local::now(), format)
}

impl Document {
    pub(crate) fn new_words(&self, text: &str, size: f64, frame: [f64; 4]) -> Result<Fields, SlideError> {
        let look = self.look();
        let mut fields = placed("text", "text")?;
        put_frame(&mut fields, frame)?;
        fields.set("text", text)?;
        fields.set_number("fontSize", size)?;
        fields.set("fontFamily", &look.body_font)?;
        fields.set("color", &look.text)?;
        Ok(fields)
    }

    pub fn put_slide_number(&mut self, slide: usize, ids: &[ElementId]) -> Result<Option<ElementId>, SlideError> {
        if self.has_kind(slide, ids, Kind::Text) {
            self.edit(Grouping::Alone, slide, ids, |element, fields| if element.kind == Kind::Text { fields.set("field", SLIDE_NUMBER) } else { Ok(()) })?;
            return Ok(None);
        }
        let mut fields = self.new_words("", SMALL_TEXT, [88.0, 90.0, 9.0, 7.0])?;
        for (key, value) in [("field", SLIDE_NUMBER), ("textAlign", "right"), ("name", "Số trang chiếu")] {
            fields.set(key, value)?;
        }
        self.add(slide, fields).map(Some)
    }

    pub fn put_date(&mut self, slide: usize, ids: &[ElementId], format: &str) -> Result<Option<ElementId>, SlideError> {
        if self.has_kind(slide, ids, Kind::Text) {
            self.edit(Grouping::Alone, slide, ids, |element, fields| {
                if element.kind != Kind::Text {
                    return Ok(());
                }
                fields.set("field", "date")?;
                fields.set("fieldFormat", format)
            })?;
            return Ok(None);
        }
        let mut fields = self.new_words("", SMALL_TEXT, [4.0, 90.0, 30.0, 7.0])?;
        for (key, value) in [("name", "Ngày giờ"), ("field", "date"), ("fieldFormat", format)] {
            fields.set(key, value)?;
        }
        self.add(slide, fields).map(Some)
    }

    pub fn add_symbol(&mut self, slide: usize, symbol: &str) -> Result<ElementId, SlideError> {
        let mut fields = self.new_words(symbol, SYMBOL_TEXT, [45.0, 43.0, 10.0, 14.0])?;
        fields.set("textAlign", "center")?;
        self.add(slide, fields)
    }

    pub fn add_model(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let mut model = Fields::default();
        model.set("type", "cube")?;
        for (key, value) in [("rotX", 25.0), ("rotY", -35.0), ("rotZ", 0.0), ("zoom", 1.0)] {
            model.set_number(key, value)?;
        }
        model.set("color", "#0284C7")?;
        let mut fields = placed("el_3d", "3d")?;
        put_frame(&mut fields, [25.0, 20.0, 50.0, 60.0])?;
        fields.set("model3d", &model)?;
        self.add(slide, fields)
    }

    pub fn add_media(&mut self, slide: usize, media: Media, (name, url): (&str, &str)) -> Result<ElementId, SlideError> {
        let mut data = Fields::default();
        data.set("url", url)?;
        let kind = match media {
            Media::Video => "video",
            Media::Audio => "audio",
        };
        if media == Media::Audio {
            data.set("name", name)?;
        }
        data.set("autoplay", &false)?;
        data.set("loop", &false)?;
        let mut fields = placed(kind, kind)?;
        if media == Media::Video {
            data.set("shape", "rounded")?;
            put_frame(&mut fields, [15.0, 15.0, 70.0, 70.0])?;
            fields.set("videoData", &data)?;
        } else {
            data.set_number("volume", 1.0)?;
            put_frame(&mut fields, [42.0, 44.0, 22.0, 12.0])?;
            fields.set("audioData", &data)?;
        }
        fields.set("name", name)?;
        fields.set("altText", name)?;
        self.add(slide, fields)
    }

    pub(crate) fn has_kind(&self, slide: usize, ids: &[ElementId], kind: Kind) -> bool {
        ids.iter().any(|id| self.element(slide, id).is_ok_and(|element| element.kind == kind))
    }
}
