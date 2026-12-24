use crate::background::{paint_of, read_fill, Fill};
use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use crate::shapes::{shape, Heads, CUSTOM};
use crate::svg_path::read_path;
use office_paint::tiny_skia::{FillRule, LineCap, LineJoin, Path, PathBuilder, Shader, Stroke, StrokeDash, Transform};
use office_paint::{Color, Rect, Surface};

const DEFAULT_FILL: Color = Color::rgb(2, 132, 199);
const HINT: Color = Color::rgb(15, 23, 42).with_alpha(89);
const HINT_WIDTH: f32 = 1.25;
const UNIT: f32 = 100.0;
const SMALLEST_HEAD: f32 = 8.0;
const HEAD_RATIO: f32 = 3.2;
const LINE_WIDTH: f32 = 2.0;
const THIN: f32 = 3.0;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tone {
    Plain,
    Empty,
    Stroke,
    Overlay(Color),
}

struct Part {
    path: Path,
    tone: Tone,
    outlined: bool,
    hint: bool,
}

struct Drawing {
    parts: Vec<Part>,
    rule: FillRule,
}

struct Inks {
    fill: Option<Shader<'static>>,
    stroke: Option<Color>,
    width: f32,
}

fn tone(name: Option<&str>) -> Tone {
    match name {
        Some("none") => Tone::Empty,
        Some("stroke") => Tone::Stroke,
        Some("lighten") => Tone::Overlay(Color::WHITE.with_alpha(102)),
        Some("lightenLess") => Tone::Overlay(Color::WHITE.with_alpha(51)),
        Some("darken") => Tone::Overlay(Color::BLACK.with_alpha(102)),
        Some("darkenLess") => Tone::Overlay(Color::BLACK.with_alpha(51)),
        _ => Tone::Plain,
    }
}

fn geometry(element: &Element, fit: Transform) -> Option<Vec<Part>> {
    let geometry = element.fields.get::<Fields>("geometry").filter(|geometry| geometry.text("shapeType") == element.shape_id())?;
    let paths = geometry.get::<Vec<Fields>>("paths").filter(|paths| !paths.is_empty())?;
    let part = |path: &Fields| {
        let outlined = path.raw("outline").is_none_or(|raw| raw.get() != "false");
        Some(Part { path: read_path(&path.text("d")?)?.transform(fit)?, tone: tone(path.text("tone").as_deref()), outlined, hint: false })
    };
    Some(paths.iter().filter_map(part).collect())
}

fn drawing(element: &Element, width: f32, height: f32) -> Drawing {
    let mut fit = Transform::from_scale(width / UNIT, height / UNIT);
    if element.fields.flag("flipH") {
        fit = fit.post_scale(-1.0, 1.0).post_translate(width, 0.0);
    }
    if element.fields.flag("flipV") {
        fit = fit.post_scale(1.0, -1.0).post_translate(0.0, height);
    }
    if let Some(parts) = geometry(element, fit) {
        return Drawing { parts, rule: FillRule::EvenOdd };
    }
    let id = element.shape_id();
    let part = |outline: &str, hint| Some(Part { path: read_path(outline)?.transform(fit)?, tone: if hint { Tone::Empty } else { Tone::Plain }, outlined: true, hint });
    let custom = element.fields.text("customPath").filter(|_| id.as_deref() == Some(CUSTOM));
    if let Some(custom) = custom {
        return Drawing { parts: part(&custom, false).into_iter().collect(), rule: FillRule::EvenOdd };
    }
    let shape = shape(id.as_deref());
    let parts = part(shape.outline, false).into_iter().chain(shape.detail.and_then(|detail| part(detail, true))).collect();
    Drawing { parts, rule: if shape.even_odd { FillRule::EvenOdd } else { FillRule::Winding } }
}

fn visible_color(fields: &Fields, key: &str) -> Option<Color> {
    color(&fields.text(key)?).filter(|color| color.alpha > 0)
}

fn inks(element: &Element, width: f32, height: f32) -> Inks {
    let fields = &element.fields;
    let gradient = || read_fill(&fields.text("gradient")?);
    let fill = match fields.text("fillType").as_deref() {
        Some("none") => None,
        Some("gradient") if fields.text("gradient").is_some() => gradient(),
        _ => Some(Fill::Solid(fields.text("fill").and_then(|text| color(&text)).unwrap_or(DEFAULT_FILL))),
    };
    let stroke_width = fields.number("strokeWidth");
    Inks {
        fill: fill.and_then(|fill| fill.shader(Rect::new(0.0, 0.0, width, height))),
        stroke: visible_color(fields, "stroke").filter(|_| stroke_width != Some(0.0)),
        width: stroke_width.filter(|width| *width > 0.0).unwrap_or(1.0) as f32,
    }
}

fn stroke(width: f32, dash: Option<(f32, f32)>) -> Stroke {
    let dash = dash.and_then(|(on, off)| StrokeDash::new(vec![on, off], 0.0));
    Stroke { width, dash, line_join: LineJoin::Round, ..Stroke::default() }
}

fn dash(element: &Element, width: f32) -> Option<(f32, f32)> {
    match element.fields.text("borderStyle").as_deref() {
        Some("dashed") => Some((width * 4.0, width * 2.5)),
        Some("dotted") => Some((width, width * 1.6)),
        _ => None,
    }
}

pub fn paint_shape(surface: &mut Surface, at: (f32, f32), element: &Element, width: f32, height: f32) {
    if element.is_line() {
        return paint_line(surface, at, element, width, height);
    }
    let (drawing, inks) = (drawing(element, width, height), inks(element, width, height));
    for part in &drawing.parts {
        paint_part(surface, Transform::from_translate(at.0, at.1), element, part, &inks, drawing.rule);
    }
}

fn paint_part(surface: &mut Surface, place: Transform, element: &Element, part: &Part, inks: &Inks, rule: FillRule) {
    let filled = matches!(part.tone, Tone::Plain | Tone::Overlay(_));
    if let Some(fill) = inks.fill.as_ref().filter(|_| filled) {
        surface.paint_path(&part.path, place, &paint_of(fill.clone()), rule);
        if let Tone::Overlay(tint) = part.tone {
            surface.fill_path(&part.path, place, tint);
        }
    }
    if let Some(ink) = inks.stroke.filter(|_| part.tone == Tone::Stroke) {
        surface.fill_path(&part.path, place, ink);
    }
    match inks.stroke {
        Some(ink) if part.outlined && part.tone != Tone::Stroke => {
            let dash = dash(element, inks.width).filter(|_| !part.hint);
            surface.stroke_path(&part.path, place, &stroke(inks.width, dash), ink);
        }
        None if part.hint => surface.stroke_path(&part.path, place, &stroke(HINT_WIDTH, None), HINT),
        _ => {}
    }
}

fn head(tip: (f32, f32), back: f32, half: f32) -> Option<Path> {
    let mut path = PathBuilder::new();
    path.move_to(tip.0, tip.1);
    path.line_to(back, tip.1 - half);
    path.line_to(back, tip.1 + half);
    path.close();
    path.finish()
}

pub fn line_thickness(element: &Element) -> f32 {
    element.fields.number("strokeWidth").filter(|width| *width > 0.0).map_or(LINE_WIDTH, |width| width as f32).max(1.0)
}

fn paint_line(surface: &mut Surface, at: (f32, f32), element: &Element, width: f32, height: f32) {
    let fields = &element.fields;
    let ink = visible_color(fields, "stroke").or_else(|| color(&fields.text("fill")?)).unwrap_or(DEFAULT_FILL);
    let thickness = line_thickness(element);
    let size = (thickness * HEAD_RATIO).max(SMALLEST_HEAD);
    let heads = shape(element.shape_id().as_deref()).line.unwrap_or(Heads::None);
    let (start, end) = (heads == Heads::Both, heads != Heads::None);
    let flipped = fields.flag("flipH");
    let turn = |x: f32| at.0 + if flipped { width - x } else { x };
    let middle = at.1 + height / 2.0;
    let (from, to) = (if start { size } else { 0.0 }, width - if end { size } else { 0.0 });
    let mut path = PathBuilder::new();
    path.move_to(turn(from), middle);
    path.line_to(turn(to.max(from)), middle);
    if let Some(path) = path.finish() {
        surface.stroke_path(&path, Transform::identity(), &line_stroke(element, thickness), ink);
    }
    let tips = [(start, 0.0, size), (end, width, width - size)];
    for path in tips.into_iter().filter(|tip| tip.0).filter_map(|(_, tip, back)| head((turn(tip), middle), turn(back), size / 2.0)) {
        surface.fill_path(&path, Transform::identity(), ink);
    }
}

fn line_stroke(element: &Element, width: f32) -> Stroke {
    match element.fields.text("borderStyle").as_deref() {
        Some("dashed") if width < THIN => stroke(width, Some((width * 3.0, width * 2.0))),
        Some("dashed") => stroke(width, Some((width * 2.0, width))),
        Some("dotted") => Stroke { line_cap: LineCap::Round, ..stroke(width, Some((0.01, width * 2.0))) },
        _ => stroke(width, None),
    }
}

pub fn hides_box(element: &Element) -> bool {
    let id = element.shape_id();
    let opaque = |text: Option<String>| text.map_or(DEFAULT_FILL, |text| color(&text).unwrap_or(DEFAULT_FILL)).alpha == u8::MAX;
    let plain = matches!(element.fields.text("fillType").as_deref(), None | Some("solid"));
    id.as_deref() == Some("rectangle") && plain && opaque(element.fields.text("fill"))
}
