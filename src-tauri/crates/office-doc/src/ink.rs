use crate::document::Document;
use crate::fields::Fields;
use crate::look::color;
use crate::view::View;
use office_paint::tiny_skia::{Color as Shade, FillRule, GradientStop, LineCap, LineJoin, LinearGradient, Paint, Path, PathBuilder, Point, SpreadMode, Stroke as Nib, Transform};
use office_paint::{Color, Surface};
use serde::Deserialize;
use serde_json::json;
use serde_json::value::{to_raw_value, RawValue};
use std::collections::BTreeSet;

const KEY: &str = "ink";
const MOST_STROKES: usize = 20_000;
const MOST_NUMBERS: usize = 4_000_000;
const FALLBACK: Color = Color::rgb(0x11, 0x18, 0x27);
const GALAXY: [Color; 5] = [Color::rgb(0x7c, 0x3a, 0xed), Color::rgb(0x25, 0x63, 0xeb), Color::rgb(0x06, 0xb6, 0xd4), Color::rgb(0xec, 0x48, 0x99), Color::rgb(0xf5, 0x9e, 0x0b)];
const RUBBER: f32 = 10.0;
const GLOW_ALPHA: f32 = 0.22;
const GLOW_RINGS: [f32; 2] = [2.4, 1.2];
const FOUNTAIN_SWELL: f32 = 1.6;
const SMOOTHED: usize = 3;
const TAPER: f32 = 5.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pen {
    #[default]
    Pen,
    Pencil,
    Highlighter,
    Fountain,
    Galaxy,
    Action,
}

impl Pen {
    pub fn name(self) -> &'static str {
        match self {
            Self::Pen => "pen",
            Self::Pencil => "pencil",
            Self::Highlighter => "highlighter",
            Self::Fountain => "fountain",
            Self::Galaxy => "galaxy",
            Self::Action => "action",
        }
    }

    pub fn opacity(self) -> f32 {
        match self {
            Self::Highlighter => 0.35,
            Self::Pencil => 0.9,
            _ => 1.0,
        }
    }

    pub fn swell(self) -> f32 {
        if self == Self::Highlighter { 4.0 } else { 1.0 }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Stroke {
    pub color: String,
    pub width: f32,
    pub opacity: f32,
    pub points: Vec<f32>,
    #[serde(default)]
    pub kind: Pen,
}

type Dot = (f32, f32);

fn tenth(value: f32) -> f64 {
    (f64::from(value) * 10.0).round() / 10.0
}

fn from_segment(at: Dot, a: Dot, b: Dot) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let share = if length > 0.0 { (((at.0 - a.0) * dx + (at.1 - a.1) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
    (at.0 - a.0 - share * dx).hypot(at.1 - a.1 - share * dy)
}

fn joined(dots: &[Dot], closed: bool) -> Option<Path> {
    let first = *dots.first()?;
    let mut path = PathBuilder::new();
    path.move_to(first.0, first.1);
    for dot in dots.iter().skip(1) {
        path.line_to(dot.0, dot.1);
    }
    if closed {
        path.close();
    } else if dots.len() == 1 {
        path.line_to(first.0, first.1);
    }
    path.finish()
}

fn heading(dots: &[Dot], at: usize) -> f32 {
    let (before, after) = (dots[at.saturating_sub(1)], dots[(at + 1).min(dots.len() - 1)]);
    (after.1 - before.1).atan2(after.0 - before.0)
}

fn fountain(dots: &[Dot], width: f32) -> Option<Path> {
    if dots.len() < 3 {
        return None;
    }
    let last = dots.len() - 1;
    let widths: Vec<f32> = (0..=last).map(|at| width * (0.3 + 0.7 * (heading(dots, at) - std::f32::consts::FRAC_PI_4).sin().abs())).collect();
    let side = |at: usize, sign: f32| {
        let near = &widths[at.saturating_sub(SMOOTHED)..(at + SMOOTHED + 1).min(dots.len())];
        let taper = ((at.min(last - at) + 1) as f32 / TAPER).min(1.0);
        let half = sign * near.iter().sum::<f32>() / near.len() as f32 * taper / 2.0;
        let (sin, cos) = (heading(dots, at) + std::f32::consts::FRAC_PI_2).sin_cos();
        (dots[at].0 + cos * half, dots[at].1 + sin * half)
    };
    let outline: Vec<Dot> = (0..=last).map(|at| side(at, 1.0)).chain((0..=last).rev().map(|at| side(at, -1.0))).collect();
    joined(&outline, true)
}

fn nib(width: f32) -> Nib {
    Nib { width, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Nib::default() }
}

impl Stroke {
    fn dots(&self) -> Vec<Dot> {
        self.points.chunks_exact(2).map(|pair| (pair[0], pair[1])).collect()
    }

    fn reach(&self) -> Option<(f32, f32)> {
        let rows = || self.points.iter().skip(1).step_by(2).copied();
        let around = self.width * (GLOW_RINGS[0] + 1.0);
        (self.points.len() > 1).then(|| (rows().fold(f32::MAX, f32::min) - around, rows().fold(f32::MIN, f32::max) + around))
    }

    fn is_near(&self, at: Dot) -> bool {
        let dots = self.dots();
        let near = |a: Dot, b: Dot| from_segment(at, a, b) <= RUBBER + self.width / 2.0;
        dots.first().is_some_and(|dot| near(*dot, *dot)) || dots.windows(2).any(|pair| near(pair[0], pair[1]))
    }

    fn paint(&self, surface: &mut Surface, shift: Dot) {
        let dots = self.dots();
        let Some(line) = joined(&dots, false) else { return };
        let ink = color(&self.color).unwrap_or(FALLBACK);
        let ink = ink.with_alpha((self.opacity.clamp(0.0, 1.0) * 255.0).round() as u8);
        let place = Transform::from_translate(shift.0, shift.1);
        match self.kind {
            Pen::Fountain => match fountain(&dots, self.width * FOUNTAIN_SWELL) {
                Some(outline) => return surface.fill_path(&outline, place, ink),
                None => surface.stroke_path(&line, place, &nib(self.width), ink),
            },
            Pen::Galaxy => return self.paint_galaxy(surface, &line, (place, ink)),
            Pen::Action => {
                let glow = ink.with_alpha((self.opacity.clamp(0.0, 1.0) * GLOW_ALPHA * 255.0) as u8);
                GLOW_RINGS.iter().for_each(|ring| surface.stroke_path(&line, place, &nib(self.width * (1.0 + ring)), glow));
                surface.stroke_path(&line, place, &nib(self.width), ink);
            }
            Pen::Pen | Pen::Pencil | Pen::Highlighter => surface.stroke_path(&line, place, &nib(self.width), ink),
        }
    }

    fn paint_galaxy(&self, surface: &mut Surface, line: &Path, (place, ink): (Transform, Color)) {
        let area = line.bounds();
        let end = Point::from_xy(area.right().max(area.left() + 1.0), area.bottom().max(area.top() + 1.0));
        let last = GALAXY.len() as f32;
        let stops = std::iter::once(ink).chain(GALAXY).enumerate().map(|(at, stop)| GradientStop::new(at as f32 / last, Shade::from_rgba8(stop.red, stop.green, stop.blue, ink.alpha))).collect();
        let shader = LinearGradient::new(Point::from_xy(area.left(), area.top()), end, stops, SpreadMode::Pad, Transform::identity());
        let (Some(shader), Some(outline)) = (shader, line.stroke(&nib(self.width), surface.scale())) else {
            return surface.stroke_path(line, place, &nib(self.width), ink);
        };
        surface.paint_path(&outline, place, &Paint { shader, anti_alias: true, ..Paint::default() }, FillRule::Winding);
    }
}

pub(crate) fn read(page: &Fields) -> Option<Vec<Stroke>> {
    if !page.has(KEY) {
        return Some(Vec::new());
    }
    let strokes: Vec<Stroke> = serde_json::from_str(page.raw(KEY)?).ok()?;
    let numbers: usize = strokes.iter().map(|stroke| stroke.points.len()).sum();
    let is_sound = |stroke: &Stroke| stroke.width.is_finite() && stroke.width >= 0.0 && stroke.opacity.is_finite() && stroke.points.iter().all(|number| number.is_finite());
    (strokes.len() <= MOST_STROKES && numbers <= MOST_NUMBERS && strokes.iter().all(is_sound)).then_some(strokes)
}

fn raws(page: &Fields) -> Vec<Box<RawValue>> {
    page.raw(KEY).and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or_default()
}

impl Document {
    fn put_ink(&mut self, strokes: &[Box<RawValue>]) {
        if let Ok(raw) = to_raw_value(strokes) {
            self.change_page(|page| page.put(KEY, raw));
        }
    }

    pub fn add_stroke(&mut self, stroke: &Stroke) {
        let mut strokes = raws(self.page());
        let points: Vec<f64> = stroke.points.iter().map(|number| tenth(*number)).collect();
        let entry = json!({"id": self.fresh_id("ink"), "color": stroke.color, "width": stroke.width, "opacity": tenth(stroke.opacity * 10.0) / 10.0, "kind": stroke.kind.name(), "points": points});
        if let Ok(raw) = to_raw_value(&entry) {
            strokes.push(raw);
            self.put_ink(&strokes);
        }
    }

    pub fn drop_strokes(&mut self, rubbed: &BTreeSet<usize>) {
        let kept: Vec<_> = raws(self.page()).into_iter().enumerate().filter(|(at, _)| !rubbed.contains(at)).map(|(_, raw)| raw).collect();
        self.put_ink(&kept);
    }

    pub fn clear_ink(&mut self) {
        if self.page().has(KEY) {
            self.put_ink(&[]);
        }
    }
}

#[derive(Default)]
pub(crate) struct Sketch {
    strokes: Vec<Stroke>,
    draft: Option<Stroke>,
    rubbed: BTreeSet<usize>,
}

impl Sketch {
    pub fn of(page: &Fields) -> Self {
        Self { strokes: read(page).unwrap_or_default(), ..Self::default() }
    }

    fn shown(&self) -> impl Iterator<Item = &Stroke> {
        self.strokes.iter().enumerate().filter(|(at, _)| !self.rubbed.contains(at)).map(|(_, stroke)| stroke).chain(&self.draft)
    }
}

impl View {
    pub(crate) fn paint_ink(&self, surface: &mut Surface, below_text: bool) {
        let shift = self.on_screen(self.page_left(0), self.page_top(0));
        let height = self.visible().1 as f32;
        for stroke in self.sketch.shown().filter(|stroke| (stroke.kind == Pen::Highlighter) == below_text) {
            if stroke.reach().is_some_and(|(top, bottom)| bottom + shift.1 >= 0.0 && top + shift.1 <= height) {
                stroke.paint(surface, shift);
            }
        }
    }

    fn on_paper(&self, (x, y): Dot) -> Dot {
        let (left, top) = self.on_screen(self.page_left(0), self.page_top(0));
        (x - left, y - top)
    }

    pub fn draw(&mut self, pen: &Stroke, at: Dot) {
        let (x, y) = self.on_paper(at);
        let draft = self.sketch.draft.get_or_insert_with(|| Stroke { points: Vec::new(), ..pen.clone() });
        if draft.points.len() < MOST_NUMBERS {
            draft.points.extend([x, y]);
        }
    }

    pub fn take_drawn(&mut self) -> Option<Stroke> {
        self.sketch.draft.take()
    }

    pub fn rub(&mut self, at: Dot) {
        let at = self.on_paper(at);
        let hit = self.sketch.strokes.iter().enumerate().filter(|(_, stroke)| stroke.is_near(at)).map(|(index, _)| index);
        self.sketch.rubbed.extend(hit.collect::<Vec<_>>());
    }

    pub fn take_rubbed(&mut self) -> BTreeSet<usize> {
        std::mem::take(&mut self.sketch.rubbed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::page_tests::sheet;
    use crate::view_tests::{Screen, PAGE_X, PAGE_Y};
    use crate::{Missing, Opened};
    use office_paint::Rect;

    fn stroke(kind: &str, y: f32) -> serde_json::Value {
        json!({"id": kind, "color": "#ff0000", "width": 6, "opacity": 1, "kind": kind, "points": [100, y, 200, y, 300, y], "zOwn": 1})
    }

    fn drawn() -> Document {
        let strokes: Vec<_> = ["pen", "pencil", "highlighter", "fountain", "galaxy", "action"].iter().enumerate().map(|(at, kind)| stroke(kind, 300.0 + 50.0 * at as f32)).collect();
        sheet(json!([{"type": "paragraph"}]), json!({"ink": strokes}))
    }

    fn inked(screen: &Screen, y: f32) -> usize {
        screen.count(Rect::new(PAGE_X + 100.0, PAGE_Y + y - 5.0, 200.0, 10.0), |pixel| pixel != [255; 3])
    }

    #[test]
    fn every_pen_is_drawn_and_a_stroke_can_be_added_and_rubbed_out() {
        let mut document = drawn();
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        assert!((0..6).all(|at| inked(&screen, 300.0 + 50.0 * at as f32) > 300));
        let pen = Stroke { color: "#0000ff".into(), width: 4.0, opacity: 1.0, points: Vec::new(), kind: Pen::Pen };
        [100.0, 200.0, 300.0].iter().for_each(|x| screen.view.draw(&pen, (PAGE_X + x, PAGE_Y + 200.0)));
        screen.paint(&document);
        assert!(inked(&screen, 200.0) > 300);
        document.add_stroke(&screen.view.take_drawn().unwrap());
        screen.view.rub((PAGE_X + 150.0, PAGE_Y + 302.0));
        document.drop_strokes(&screen.view.take_rubbed());
        screen.paint(&document);
        assert!(inked(&screen, 200.0) > 300 && inked(&screen, 300.0) == 0);
        let Opened::Ready(mut kept) = Document::open(&document.bytes().unwrap()).unwrap() else { panic!("the drawing opens") };
        let ink = kept.page().json("ink").unwrap();
        assert_eq!((ink.as_array().unwrap().len(), &ink[0]["zOwn"], &ink[5]["points"]), (6, &json!(1), &json!([100.0, 200.0, 200.0, 200.0, 300.0, 200.0])));
        kept.clear_ink();
        assert!(!kept.page().has("ink"));
        kept.undo();
        assert_eq!(read(kept.page()).unwrap().len(), 6);
    }

    #[test]
    fn a_drawing_that_cannot_be_read_goes_to_the_full_editor() {
        let file = json!({"kind": "doc", "json": {"type": "doc", "content": [{"type": "paragraph"}]}, "page": {"ink": [{"id": "a", "points": "x"}]}});
        assert!(matches!(Document::open(file.to_string().as_bytes()).unwrap(), Opened::NeedsFullEditor(found) if found == [Missing::Ink]));
    }
}
