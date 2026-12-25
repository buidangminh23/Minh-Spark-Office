use crate::document::{Document, Grouping, SLIDE_HEIGHT};
use crate::element::{ElementId, Kind};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::pictures::is_readable;

const ADJUST: &str = "imageAdjust";
const CROP: &str = "crop";
const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
const NEUTRAL: [(&str, f64); 9] = [("brightness", 0.0), ("contrast", 0.0), ("saturation", 100.0), ("temperature", 6500.0), ("sharpness", 0.0), ("grayscale", 0.0), ("sepia", 0.0), ("hue", 0.0), ("invert", 0.0)];
const RECOLOR_KEYS: [&str; 7] = ["grayscale", "sepia", "hue", "saturation", "invert", "brightness", "contrast"];
const MOST_CROP: f64 = 90.0;

pub const CROP_RATIOS: [(&str, f64, f64); 7] = [("1:1", 1.0, 1.0), ("4:3", 4.0, 3.0), ("3:4", 3.0, 4.0), ("16:9", 16.0, 9.0), ("9:16", 9.0, 16.0), ("3:2", 3.0, 2.0), ("2:3", 2.0, 3.0)];
pub const MASKS: [(&str, &str); 6] = [("none", "Không cắt theo hình"), ("circle", "Hình tròn"), ("rounded", "Bo góc"), ("hexagon", "Lục giác"), ("star", "Ngôi sao"), ("diamond", "Hình thoi")];

type Tones = &'static [(&'static str, f64)];

pub const RECOLORS: [(&str, Tones); 10] = [
    ("Không đổi màu", &[]),
    ("Thang xám", &[("grayscale", 100.0)]),
    ("Nâu đỏ (Sepia)", &[("sepia", 100.0)]),
    ("Bạc màu", &[("brightness", 45.0), ("contrast", -55.0)]),
    ("Đen trắng 50%", &[("grayscale", 100.0), ("contrast", 200.0)]),
    ("Tông xanh dương", &[("sepia", 60.0), ("hue", 180.0), ("saturation", 160.0)]),
    ("Tông xanh lá", &[("sepia", 60.0), ("hue", 70.0), ("saturation", 150.0)]),
    ("Tông cam", &[("sepia", 70.0), ("hue", -10.0), ("saturation", 180.0)]),
    ("Tông tím", &[("sepia", 60.0), ("hue", 230.0), ("saturation", 150.0)]),
    ("Đảo màu", &[("invert", 100.0)]),
];

pub const ARTISTIC: [(&str, &str); 12] = [
    ("none", "Không có"),
    ("blur", "Làm mờ"),
    ("pencil", "Phác thảo bút chì"),
    ("line-drawing", "Vẽ nét"),
    ("watercolor", "Màu nước"),
    ("posterize", "Áp phích"),
    ("glow-diffused", "Phát sáng khuếch tán"),
    ("film-grain", "Hạt phim"),
    ("cement", "Xi măng"),
    ("pastel", "Phấn màu"),
    ("emboss", "Chạm nổi"),
    ("cutout", "Cắt giấy"),
];

#[derive(Clone, Debug, PartialEq)]
pub enum PictureChange {
    Tone(&'static str, f64),
    Recolor(Tones),
    Artistic(&'static str),
    Crop([f64; 4]),
    CropTo(f64),
    Mask(&'static str),
    Source(String),
    Reset,
}

fn is_neutral(key: &str, value: f64) -> bool {
    NEUTRAL.iter().any(|(known, neutral)| *known == key && *neutral == value)
}

fn adjust(fields: &mut Fields, change: impl FnOnce(&mut Fields) -> Result<(), SlideError>) -> Result<(), SlideError> {
    let mut tones = fields.get::<Fields>(ADJUST).unwrap_or_default();
    change(&mut tones)?;
    if tones.keys().next().is_none() {
        fields.remove(ADJUST);
        return Ok(());
    }
    fields.set(ADJUST, &tones)
}

fn put_crop(fields: &mut Fields, sides: [f64; 4]) -> Result<(), SlideError> {
    if sides.iter().all(|side| *side <= 0.0) {
        fields.remove(CROP);
        return Ok(());
    }
    let mut crop = Fields::default();
    for (key, side) in SIDES.into_iter().zip(sides) {
        crop.set_number(key, side.clamp(0.0, MOST_CROP))?;
    }
    fields.set(CROP, &crop)
}

fn crop_to(ratio: f64, shown: f64) -> [f64; 4] {
    let spare = |keep: f64| (1.0 - keep) / 2.0 * 100.0;
    if shown > ratio {
        let side = spare(ratio / shown);
        [0.0, side, 0.0, side]
    } else {
        let side = spare(shown / ratio);
        [side, 0.0, side, 0.0]
    }
}

impl PictureChange {
    fn write(&self, fields: &mut Fields, shown: f64) -> Result<(), SlideError> {
        match self {
            Self::Tone(key, value) => adjust(fields, |tones| {
                if is_neutral(key, *value) {
                    tones.remove(key);
                    return Ok(());
                }
                tones.set_number(key, *value)
            }),
            Self::Recolor(wanted) => adjust(fields, |tones| {
                RECOLOR_KEYS.iter().for_each(|key| tones.remove(key));
                wanted.iter().try_for_each(|(key, value)| tones.set_number(key, *value))
            }),
            Self::Artistic("none") => adjust(fields, |tones| {
                tones.remove("artistic");
                Ok(())
            }),
            Self::Artistic(name) => adjust(fields, |tones| tones.set("artistic", name)),
            Self::Crop(sides) => put_crop(fields, *sides),
            Self::CropTo(ratio) => put_crop(fields, crop_to(*ratio, shown)),
            Self::Mask(name) => fields.set("imageMask", name),
            Self::Source(source) => {
                fields.set("src", source)?;
                fields.remove("originalSrc");
                fields.remove(CROP);
                Ok(())
            }
            Self::Reset => {
                [ADJUST, CROP, "imageMask"].iter().for_each(|key| fields.remove(key));
                let Some(original) = fields.text("originalSrc") else { return Ok(()) };
                fields.set("src", &original)?;
                fields.remove("originalSrc");
                Ok(())
            }
        }
    }
}

impl Document {
    pub fn change_picture(&mut self, slide: usize, ids: &[ElementId], change: &PictureChange) -> Result<(), SlideError> {
        self.change_pictures(slide, ids, std::slice::from_ref(change))
    }

    pub fn change_pictures(&mut self, slide: usize, ids: &[ElementId], changes: &[PictureChange]) -> Result<(), SlideError> {
        if changes.iter().any(|change| matches!(change, PictureChange::Source(source) if !is_readable(source))) {
            return Err(SlideError::Content("the picture cannot be read".to_owned()));
        }
        let aspect = f64::from(self.aspect().width() / SLIDE_HEIGHT);
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if element.kind != Kind::Image {
                return Ok(());
            }
            let frame = element.frame();
            let shown = frame.width * aspect / frame.height.max(f64::EPSILON);
            changes.iter().try_for_each(|change| change.write(fields, shown))
        })
    }

    pub fn crop_of(&self, slide: usize, id: &ElementId) -> [f64; 4] {
        let crop = self.element(slide, id).ok().and_then(|element| element.fields.get::<Fields>(CROP)).unwrap_or_default();
        SIDES.map(|side| crop.number(side).unwrap_or(0.0))
    }

    pub fn tone_of(&self, slide: usize, id: &ElementId, key: &str) -> f64 {
        let tones = self.element(slide, id).ok().and_then(|element| element.fields.get::<Fields>(ADJUST)).unwrap_or_default();
        tones.number(key).or_else(|| NEUTRAL.iter().find(|(known, _)| *known == key).map(|(_, value)| *value)).unwrap_or(0.0)
    }
}
