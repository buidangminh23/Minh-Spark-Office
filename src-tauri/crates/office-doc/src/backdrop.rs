use crate::fields::Fields;
use crate::inline::Picture;
use crate::look::color;
use crate::pictures::Pictures;
use crate::support::PICTURE_TYPES;
use office_paint::tiny_skia::{PathBuilder, Transform};
use office_paint::{Bitmap, Color, Fonts, Rect, Surface, TextDetail, TextOptions, TextStyle};
use serde_json::Value as Json;
use std::sync::Arc;

const RULED: Color = Color::rgb(0xbf, 0xd0, 0xe6);
const GRID: Color = Color::rgb(0xd7, 0xe0, 0xec);
const DOT: Color = Color::rgb(0x9f, 0xb0, 0xc6);
const DOT_STEP: f32 = 16.0;
const DOT_RADIUS: f32 = 1.2;
const TURN: f32 = -35.0;
const WEIGHT: f32 = 800.0;
const SPACING: f32 = 8.0;
const SIZE: f32 = 64.0;
const LARGEST_SIZE: f32 = 400.0;
const INK: Color = Color::rgb(15, 23, 42);
const PLAIN_OPACITY: f32 = 0.07;
const COLORED_OPACITY: f32 = 0.15;
const PICTURE_OPACITY: f32 = 0.2;
const PICTURE_SHARE: f32 = 0.7;
const LARGEST_LAYER: f32 = 4096.0;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Pattern {
    Ruled(f32),
    Grid(f32),
    Dots,
}

enum Stamp {
    Words(String, TextStyle),
    Picture(Arc<Picture>),
}

struct Watermark {
    stamp: Stamp,
    turn: f32,
    opacity: f32,
}

#[derive(Default)]
pub struct Backdrop {
    pattern: Option<Pattern>,
    watermark: Option<Watermark>,
}

fn pattern(page: &Fields) -> Option<Pattern> {
    Some(match page.text("background")?.as_str() {
        "ruled-narrow" => Pattern::Ruled(24.0),
        "ruled-wide" => Pattern::Ruled(32.0),
        "grid-small" => Pattern::Grid(16.0),
        "grid-large" => Pattern::Grid(32.0),
        "dots" => Pattern::Dots,
        _ => return None,
    })
}

pub fn is_unreadable(page: &Fields) -> bool {
    let options = page.json("watermarkOptions").unwrap_or_default();
    let source = options["image"].as_str().unwrap_or_default();
    options["kind"] == "image" && !source.is_empty() && !PICTURE_TYPES.iter().any(|kind| source.starts_with(kind))
}

fn words(page: &Fields, options: &Json) -> Option<Watermark> {
    let text = page.text("watermark").filter(|text| !text.is_empty())?;
    let ink = options["color"].as_str().and_then(color);
    let opacity = options["opacity"].as_f64().map(|opacity| opacity.clamp(0.0, 1.0) as f32);
    let style = TextStyle {
        family: options["font"].as_str().unwrap_or_default().to_owned(),
        size: options["size"].as_f64().filter(|size| *size > 0.0).map_or(SIZE, |size| (size as f32).min(LARGEST_SIZE)),
        color: ink.unwrap_or(INK),
        ..TextStyle::default()
    };
    let opacity = opacity.unwrap_or(if ink.is_some() { COLORED_OPACITY } else { PLAIN_OPACITY });
    Some(Watermark { stamp: Stamp::Words(text.replace(['\n', '\r', '\t'], " "), style), turn: 0.0, opacity })
}

fn watermark(page: &Fields) -> Option<Watermark> {
    let options = page.json("watermarkOptions").unwrap_or_default();
    let mark = if options["kind"] == "image" {
        let source = options["image"].as_str().filter(|source| !source.is_empty())?;
        let picture = Arc::new(Picture { attrs: Fields::from([("src", source.into())]) });
        Watermark { stamp: Stamp::Picture(picture), turn: 0.0, opacity: options["opacity"].as_f64().map_or(PICTURE_OPACITY, |opacity| opacity.clamp(0.0, 1.0) as f32) }
    } else {
        words(page, &options)?
    };
    Some(Watermark { turn: if options["layout"] == "horizontal" { 0.0 } else { TURN }, ..mark })
}

impl Backdrop {
    pub fn read(page: &Fields) -> Self {
        Self { pattern: pattern(page), watermark: watermark(page) }
    }

    pub fn paint_pattern(&self, surface: &mut Surface, area: Rect) {
        let thin = (surface.scale().round() as i32).max(1);
        let steps = |length: f32, step: f32| (0..(length / step).ceil() as usize).map(move |index| index as f32 * step);
        match self.pattern {
            None => {}
            Some(Pattern::Ruled(step)) => steps(area.height, step).skip(1).for_each(|y| surface.horizontal(area.x, area.y + y - 1.0, area.width, thin, RULED)),
            Some(Pattern::Grid(step)) => {
                steps(area.width, step).for_each(|x| surface.vertical(area.x + x, area.y, area.height, thin, GRID));
                steps(area.height, step).for_each(|y| surface.horizontal(area.x, area.y + y, area.width, thin, GRID));
            }
            Some(Pattern::Dots) => {
                let mut path = PathBuilder::new();
                for y in steps(area.height, DOT_STEP) {
                    steps(area.width, DOT_STEP).for_each(|x| path.push_circle(area.x + x + DOT_STEP / 2.0, area.y + y + DOT_STEP / 2.0, DOT_RADIUS));
                }
                if let Some(path) = path.finish() {
                    surface.fill_path(&path, Transform::identity(), DOT);
                }
            }
        }
    }

    pub fn paint_watermark(&self, fonts: &mut Fonts, surface: &mut Surface, pictures: &mut Pictures, area: Rect) {
        let Some(mark) = &self.watermark else { return };
        surface.push_clip(area);
        match &mark.stamp {
            Stamp::Words(text, style) => {
                let layer = lettering(fonts, text, style, surface.scale());
                surface.image(&layer.0, middle(area, layer.1), mark.turned(area), mark.opacity);
            }
            Stamp::Picture(picture) => {
                let natural = pictures.natural(picture);
                let fit = (area.width * PICTURE_SHARE / natural.0).min(area.height * PICTURE_SHARE / natural.1).min(1.0);
                let size = (natural.0 * fit, natural.1 * fit);
                let pixels = ((size.0 * surface.scale()).ceil().max(1.0) as u32, (size.1 * surface.scale()).ceil().max(1.0) as u32);
                if let Some(bitmap) = pictures.bitmap(picture, pixels) {
                    surface.image(bitmap, middle(area, size), mark.turned(area), mark.opacity);
                }
            }
        }
        surface.pop_clip();
    }
}

impl Watermark {
    fn turned(&self, area: Rect) -> Transform {
        Transform::from_rotate_at(self.turn, area.x + area.width / 2.0, area.y + area.height / 2.0)
    }
}

fn middle(area: Rect, (width, height): (f32, f32)) -> Rect {
    Rect::new(area.x + (area.width - width) / 2.0, area.y + (area.height - height) / 2.0, width, height)
}

fn lettering(fonts: &mut Fonts, text: &str, style: &TextStyle, scale: f32) -> (Bitmap, (f32, f32)) {
    let detail = TextDetail { weight: Some(WEIGHT), letter_spacing: SPACING };
    let mut block = fonts.layout_with(text, style, &[], TextOptions::default(), detail, scale);
    let widest = block.width().max(1.0) * scale;
    if widest > LARGEST_LAYER {
        block = fonts.layout_with(text, style, &[], TextOptions::default(), detail, scale * LARGEST_LAYER / widest);
    }
    let size = (block.width().max(1.0), block.height().max(1.0));
    let mut layer = Bitmap::new((size.0 * block.scale()).ceil() as u32, (size.1 * block.scale()).ceil() as u32);
    fonts.draw(&mut layer.surface(block.scale()), &block, 0.0, 0.0);
    (layer, size)
}
