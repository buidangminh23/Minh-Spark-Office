use crate::board::{polyline, round_stroke, Board};
use crate::cards::{paint_audio, paint_cameo, paint_code, paint_countdown, paint_formula, paint_object, paint_poll, paint_video_marks, paint_zoom, video_radius};
use crate::charts::Chart;
use crate::color::color;
use crate::element::Element;
use crate::fields::{raw, Fields};
use crate::icons::paint_icon;
use crate::image_paint::rounded;
use crate::layer::Layer;
use crate::model::paint_model;
use crate::pictures::is_readable;
use crate::scene::Scene;
use crate::smart::paint_smart;
use office_paint::tiny_skia::Transform;
use office_paint::{Color, Rect, Surface};

const INK_LIMIT: usize = 200_000;
const INK_WIDTH: f64 = 3.0;
const KINDS: [&str; 15] = ["chart", "smartart", "math", "ink", "3d", "video", "audio", "countdown", "poll", "icon", "zoom", "cameo", "object", "code", "qr"];

pub fn is_drawn(element: &Element) -> bool {
    element.fields.text("type").is_some_and(|kind| KINDS.contains(&kind.as_str()))
}

fn paint_ink(element: &Element, board: &mut Board, (width, height): (f32, f32)) {
    let fields = &element.fields;
    let numbers: Vec<Option<f64>> = fields.get("inkPoints").unwrap_or_default();
    let points: Vec<(f32, f32)> = numbers.as_chunks::<2>().0.iter().take(INK_LIMIT).filter_map(|pair| Some((pair[0]? as f32 / 100.0 * width, pair[1]? as f32 / 100.0 * height))).filter(|(x, y)| x.is_finite() && y.is_finite()).collect();
    let ink = fields.text("inkColor").and_then(|text| color(&text)).unwrap_or(Color::BLACK);
    let size = fields.number("inkWidth").filter(|size| *size > 0.0).unwrap_or(INK_WIDTH) as f32;
    if let [point] = points.as_slice() {
        return board.dot(*point, size / 2.0, ink);
    }
    if let Some(path) = polyline(&points) {
        board.stroke(&path, &round_stroke(size), ink);
    }
}

impl Scene<'_> {
    pub(crate) fn drawing(&mut self, surface: &mut Surface, at: (f32, f32), element: &Element, place: Rect) {
        let size = (place.width, place.height);
        let kind = element.fields.text("type").unwrap_or_default();
        if kind == "video" {
            self.video(surface, at, element, size);
        }
        let mut board = Board { surface, fonts: self.fonts, at, zoom: 1.0 };
        match kind.as_str() {
            "chart" => Chart::of(element).iter().for_each(|chart| chart.paint(&mut board, size)),
            "smartart" => paint_smart(element, &mut board, size),
            "math" => paint_formula(element, &mut board, size),
            "ink" => paint_ink(element, &mut board, size),
            "3d" => paint_model(element, &mut board, size),
            "video" => paint_video_marks(element, &mut board, size),
            "audio" => paint_audio(element, &mut board, size),
            "countdown" => paint_countdown(element, &mut board, size),
            "poll" => paint_poll(element, &mut board, size),
            "icon" => paint_icon(element, &mut board, size),
            "zoom" => paint_zoom(element, &mut board, size),
            "cameo" => paint_cameo(element, &mut board, size),
            "object" => paint_object(element, &mut board, size),
            "code" => paint_code(element, &mut board, size),
            _ => {}
        }
    }

    fn video(&mut self, surface: &mut Surface, at: (f32, f32), element: &Element, size: (f32, f32)) {
        let data: Fields = element.fields.get("videoData").unwrap_or_default();
        let area = Rect::new(0.0, 0.0, size.0, size.1);
        let Some(outline) = rounded(area, video_radius(data.text("shape").as_deref())) else { return };
        surface.fill_path(&outline, Transform::from_translate(at.0, at.1), Color::BLACK);
        let Some(holder) = element.fields.raw("videoData") else { return };
        let Some(source) = self.pictures.source_of(holder, || data.text("poster").filter(|url| is_readable(url)).and_then(|url| raw(&url).ok())) else { return };
        let Some(picture) = self.pictures.get(&source, None, size.0.max(size.1), self.page.scale) else { return };
        let grown = (size.0 / picture.natural.0).max(size.1 / picture.natural.1);
        let (width, height) = (picture.natural.0 * grown, picture.natural.1 * grown);
        let mut layer = Layer::exact(area, surface.scale());
        layer.draw(|surface, origin| {
            surface.image(&picture.bitmap, Rect::new(origin.0 + (size.0 - width) / 2.0, origin.1 + (size.1 - height) / 2.0, width, height), Transform::identity(), 1.0);
        });
        let mut mask = Layer::exact(area, surface.scale());
        mask.draw(|surface, origin| surface.fill_path(&outline, Transform::from_translate(origin.0, origin.1), Color::BLACK));
        layer.keep_inside(&mask);
        layer.put(surface, at, Transform::identity(), 1.0);
    }
}
