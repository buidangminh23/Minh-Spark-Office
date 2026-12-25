use crate::background::{paint_of, read_fill, Fill};
use crate::color::color;
use crate::document::{Document, SLIDE_HEIGHT};
use crate::element::{Element, ElementId, Kind};
use crate::fields::{raw, Fields, Raw};
use crate::image_paint::{drawn_side, paint_image, rounded};
use crate::layer::{cast, Layer, Shadow};
use crate::master::paint_master;
use crate::pictures::{Picture, Pictures};
use crate::shape_paint::{hides_box, paint_shape};
use crate::slide::Slide;
use crate::table::paint_table;
use crate::text::{Page, TextBody};
use crate::text_paint::paint_text;
use office_paint::tiny_skia::{FillRule, Transform};
use office_paint::{Color, Fonts, Rect, Surface};

const OVERHANG: f32 = 48.0;
const SHADOW_COLOR: Color = Color::BLACK.with_alpha(64);

pub struct Scene<'a> {
    pub document: &'a Document,
    pub fonts: &'a mut Fonts,
    pub pictures: &'a mut Pictures,
    pub page: Page,
    pub editing: Option<&'a ElementId>,
}

pub fn box_of(element: &Element, page_width: f32) -> Rect {
    let frame = element.frame();
    let part = |value: f64, whole: f32| value as f32 / 100.0 * whole;
    Rect::new(part(frame.x, page_width), part(frame.y, SLIDE_HEIGHT), part(frame.width, page_width).max(0.0), part(frame.height, SLIDE_HEIGHT).max(0.0))
}

fn shadow(element: &Element) -> Option<Shadow> {
    let fields = &element.fields;
    let number = |key: &str, fallback: f32| fields.number(key).map_or(fallback, |value| value as f32);
    let ink = || fields.text("shadowColor").and_then(|text| color(&text)).unwrap_or(SHADOW_COLOR);
    fields.flag("shapeShadow").then(|| Shadow { across: 0.0, down: number("shadowOffsetY", 6.0), blur: number("shadowBlur", 12.0).max(0.0), color: ink() })
}

impl Scene<'_> {
    pub fn paint(&mut self, surface: &mut Surface, at: (f32, f32), slide: &Slide) {
        self.background(surface, at, slide);
        paint_master(self, surface, at, slide);
        for element in slide.stacked() {
            self.element(surface, at, element);
        }
    }

    fn background(&mut self, surface: &mut Surface, at: (f32, f32), slide: &Slide) {
        let area = Rect::new(0.0, 0.0, self.page.width, SLIDE_HEIGHT);
        surface.fill(Rect::new(at.0, at.1, area.width, area.height), Color::WHITE);
        let Some(value) = slide.fields.get::<Fields>("background").and_then(|background| background.text("value")) else { return };
        match read_fill(&value) {
            Some(Fill::Solid(color)) => surface.fill(Rect::new(at.0, at.1, area.width, area.height), color),
            Some(Fill::Picture(url)) => self.picture_background(surface, at, slide, &url),
            Some(fill) => {
                let (Some(shader), Some(path)) = (fill.shader(area), rounded(area, 0.0)) else { return };
                surface.paint_path(&path, Transform::from_translate(at.0, at.1), &paint_of(shader), FillRule::Winding);
            }
            None => {}
        }
    }

    fn picture_background(&mut self, surface: &mut Surface, at: (f32, f32), slide: &Slide, url: &str) {
        let Some(key) = slide.fields.raw("background") else { return };
        let Some(source) = self.pictures.source_of(key, || raw(url).ok()) else { return };
        let Some(picture) = self.pictures.get(&source, None, self.page.width.max(SLIDE_HEIGHT), self.page.scale) else { return };
        let grown = (self.page.width / picture.natural.0).max(SLIDE_HEIGHT / picture.natural.1);
        let (width, height) = (picture.natural.0 * grown, picture.natural.1 * grown);
        let target = Rect::new(at.0 + (self.page.width - width) / 2.0, at.1 + (SLIDE_HEIGHT - height) / 2.0, width, height);
        surface.image(&picture.bitmap, target, Transform::identity(), 1.0);
    }

    fn element(&mut self, surface: &mut Surface, at: (f32, f32), element: &Element) {
        let place = box_of(element, self.page.width);
        let (turn, opacity) = (element.rotation() as f32, element.opacity() as f32);
        if place.width <= 0.0 || place.height <= 0.0 || opacity <= 0.0 {
            return;
        }
        let corner = (at.0 + place.x, at.1 + place.y);
        let text = TextBody::of(element, self.fonts, self.page, self.editing == Some(&element.id));
        if turn % 360.0 == 0.0 && opacity >= 1.0 {
            return self.content(surface, corner, element, place, text.as_ref());
        }
        let mut layer = Layer::new(self.reach(element, place, text.as_ref()), surface.scale());
        layer.draw(|surface, origin| self.at_scale(surface.scale(), |scene| {
            let text = TextBody::of(element, scene.fonts, scene.page, scene.editing == Some(&element.id));
            scene.content(surface, origin, element, place, text.as_ref());
        }));
        let spin = Transform::from_rotate_at(turn, corner.0 + place.width / 2.0, corner.1 + place.height / 2.0);
        layer.put(surface, corner, spin, opacity);
    }

    fn at_scale(&mut self, scale: f32, paint: impl FnOnce(&mut Self)) {
        let kept = std::mem::replace(&mut self.page.scale, scale);
        paint(self);
        self.page.scale = kept;
    }

    fn reach(&self, element: &Element, place: Rect, text: Option<&TextBody>) -> Rect {
        let shade = shadow(element).map_or(0.0, |shadow| shadow.blur * 1.5 + shadow.down.abs());
        let stroke = element.fields.number("strokeWidth").unwrap_or(1.0) as f32;
        let margin = OVERHANG.max(shade).max(stroke);
        let top = text.map_or(0.0, |body| body.y.min(0.0));
        let bottom = text.map_or(0.0, |body| body.y + body.block.height()).max(place.height);
        let mirror = if element.fields.flag("reflection") { place.height } else { 0.0 };
        Rect::new(-margin, top - margin, place.width + margin * 2.0, bottom - top + margin * 2.0 + mirror)
    }

    fn content(&mut self, surface: &mut Surface, at: (f32, f32), element: &Element, place: Rect, text: Option<&TextBody>) {
        if let Some(shadow) = shadow(element) {
            self.box_shadow(surface, at, element, place, shadow);
        }
        match element.kind {
            Kind::Shape => paint_shape(surface, at, element, place.width, place.height),
            Kind::Image => self.image(surface, at, element, place),
            Kind::Table => paint_table(surface, at, element, self.fonts, self.page, (place.width, place.height)),
            Kind::Other => self.drawing(surface, at, element, place),
            Kind::Text => {}
        }
        if let Some(body) = text {
            paint_text(surface, self.fonts, at, element, body);
        }
    }

    fn box_shadow(&self, surface: &mut Surface, at: (f32, f32), element: &Element, place: Rect, shadow: Shadow) {
        let area = Rect::new(0.0, 0.0, place.width, place.height);
        let Some(path) = rounded(area, 0.0) else { return };
        let fill = |surface: &mut Surface, origin: (f32, f32)| surface.fill_path(&path, Transform::from_translate(origin.0, origin.1), Color::BLACK);
        cast(surface, at, area, shadow, (!hides_box(element)).then_some(&path), fill);
    }

    fn image(&mut self, surface: &mut Surface, at: (f32, f32), element: &Element, place: Rect) {
        let Some(source) = element.fields.raw("src") else { return };
        let Some(picture) = self.sharp(source, element.fields.raw("imageAdjust"), element, place) else { return };
        paint_image(surface, at, element, &picture, place.width, place.height);
    }

    fn sharp(&mut self, source: &Raw, adjust: Option<&Raw>, element: &Element, place: Rect) -> Option<Picture> {
        let side = place.width.max(place.height);
        let first = self.pictures.get(source, adjust, side, self.page.scale)?;
        let drawn = drawn_side(element, first.natural, place.width, place.height);
        if drawn <= side { Some(first) } else { self.pictures.get(source, adjust, drawn, self.page.scale) }
    }
}
