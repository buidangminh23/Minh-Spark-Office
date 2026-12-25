use crate::background::{paint_of, Fill};
use crate::image_paint::rounded;
use crate::layer::{cast, Layer, Shadow};
use office_paint::tiny_skia::{FillRule, LineCap, LineJoin, Path, PathBuilder, Stroke, Transform};
use office_paint::{Alignment, Color, Fonts, Rect, Surface, TextBlock, TextOptions, TextStyle};

pub const SANS: &str = "Segoe UI, sans-serif";
pub const MONO: &str = "Consolas, monospace";
const QUARTER: f32 = -90.0;
const LETTER_LIMIT: usize = 20_000;

#[derive(Clone, Copy)]
pub enum Anchor {
    Start,
    Middle,
    End,
}

#[derive(Clone, Copy)]
pub struct Ink<'a> {
    pub family: &'a str,
    pub size: f32,
    pub bold: bool,
    pub color: Color,
}

impl<'a> Ink<'a> {
    pub fn new(size: f32, color: Color) -> Self {
        Self { family: SANS, size, bold: false, color }
    }

    pub fn bold(self) -> Self {
        Self { bold: true, ..self }
    }

    pub fn family(self, family: &'a str) -> Self {
        Self { family, ..self }
    }
}

pub struct Board<'b, 's> {
    pub surface: &'b mut Surface<'s>,
    pub fonts: &'b mut Fonts,
    pub at: (f32, f32),
    pub zoom: f32,
}

pub fn polyline(points: &[(f32, f32)]) -> Option<Path> {
    let mut path = PathBuilder::new();
    for (index, (x, y)) in points.iter().enumerate() {
        if index == 0 { path.move_to(*x, *y) } else { path.line_to(*x, *y) }
    }
    path.finish()
}

pub fn round_stroke(width: f32) -> Stroke {
    Stroke { width, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Stroke::default() }
}

impl Board<'_, '_> {
    pub fn fit(&mut self, (width, height): (f32, f32), size: (f32, f32)) {
        self.zoom = (size.0 / width).min(size.1 / height);
        self.at = (self.at.0 + (size.0 - width * self.zoom) / 2.0, self.at.1 + (size.1 - height * self.zoom) / 2.0);
    }

    fn transform(&self) -> Transform {
        Transform::from_row(self.zoom, 0.0, 0.0, self.zoom, self.at.0, self.at.1)
    }

    pub fn place(&self, area: Rect) -> Rect {
        Rect::new(self.at.0 + area.x * self.zoom, self.at.1 + area.y * self.zoom, area.width * self.zoom, area.height * self.zoom)
    }

    pub fn fill(&mut self, path: &Path, color: Color) {
        self.surface.fill_path(path, self.transform(), color);
    }

    pub fn stroke(&mut self, path: &Path, stroke: &Stroke, color: Color) {
        self.surface.stroke_path(path, self.transform(), stroke, color);
    }

    pub fn round(&mut self, area: Rect, radius: f32, color: Color) {
        if let Some(path) = rounded(area, radius) {
            self.fill(&path, color);
        }
    }

    pub fn shaded(&mut self, area: Rect, radius: f32, fill: &Fill) {
        if let (Some(shader), Some(path)) = (fill.shader(area), rounded(area, radius)) {
            self.surface.paint_path(&path, self.transform(), &paint_of(shader), FillRule::Winding);
        }
    }

    pub fn border(&mut self, area: Rect, radius: f32, (width, color): (f32, Color)) {
        let inner = Rect::new(area.x + width / 2.0, area.y + width / 2.0, area.width - width, area.height - width);
        if let Some(path) = rounded(inner, (radius - width / 2.0).max(0.0)) {
            self.stroke(&path, &Stroke { width, ..Stroke::default() }, color);
        }
    }

    pub fn shade(&mut self, area: Rect, radius: f32, shadow: Shadow) {
        let Some(path) = rounded(area, radius) else { return };
        let zoom = self.zoom;
        cast(self.surface, self.at, area, shadow, Some(&path), |surface, origin| surface.fill_path(&path, Transform::from_row(zoom, 0.0, 0.0, zoom, origin.0, origin.1), Color::BLACK));
    }

    pub fn line(&mut self, points: &[(f32, f32)], width: f32, color: Color) {
        if let Some(path) = polyline(points) {
            self.stroke(&path, &Stroke { width, ..Stroke::default() }, color);
        }
    }

    pub fn dot(&mut self, (x, y): (f32, f32), radius: f32, color: Color) {
        if let Some(path) = PathBuilder::from_circle(x, y, radius) {
            self.fill(&path, color);
        }
    }

    fn layout(&mut self, text: &str, ink: Ink, options: TextOptions) -> TextBlock {
        let style = TextStyle { family: ink.family.to_owned(), size: ink.size * self.zoom, bold: ink.bold, color: ink.color, ..TextStyle::default() };
        let end = text.char_indices().nth(LETTER_LIMIT).map_or(text.len(), |(end, _)| end);
        self.fonts.layout(&text[..end], &style, &[], options, self.surface.scale())
    }

    pub fn width_of(&mut self, text: &str, ink: Ink) -> f32 {
        self.layout(text, ink, TextOptions::default()).width() / self.zoom
    }

    pub fn label(&mut self, text: &str, ink: Ink, anchor: Anchor, (x, y): (f32, f32)) {
        let block = self.layout(text, ink, TextOptions::default());
        let (left, top) = self.corner(&block, anchor);
        self.fonts.draw(self.surface, &block, self.at.0 + x * self.zoom + left, self.at.1 + y * self.zoom + top);
    }

    fn corner(&self, block: &TextBlock, anchor: Anchor) -> (f32, f32) {
        let baseline = block.layout().get(0).map_or(0.0, |line| line.metrics().baseline) / block.scale();
        let left = match anchor {
            Anchor::Start => 0.0,
            Anchor::Middle => -block.width() / 2.0,
            Anchor::End => -block.width(),
        };
        (left, -baseline)
    }

    pub fn upright(&mut self, text: &str, ink: Ink, (x, y): (f32, f32)) {
        let block = self.layout(text, ink, TextOptions::default());
        let (left, top) = self.corner(&block, Anchor::Middle);
        let point = (self.at.0 + x * self.zoom, self.at.1 + y * self.zoom);
        let mut layer = Layer::exact(Rect::new(left, top, block.width(), block.height()), self.surface.scale());
        layer.draw(|surface, origin| self.fonts.draw(surface, &block, origin.0 + left, origin.1 + top));
        layer.put(self.surface, point, Transform::from_rotate_at(QUARTER, point.0, point.1), 1.0);
    }

    pub fn write(&mut self, text: &str, ink: Ink, (area, align, line_height): (Rect, Alignment, f32)) -> f32 {
        let options = TextOptions { width: Some((area.width * self.zoom).max(1.0)), align, line_height: Some(line_height) };
        let block = self.layout(text, ink, options);
        self.fonts.draw(self.surface, &block, self.at.0 + area.x * self.zoom, self.at.1 + area.y * self.zoom);
        block.height() / self.zoom
    }

    pub fn clipped(&mut self, area: Rect, paint: impl FnOnce(&mut Self)) {
        let area = self.place(area);
        self.surface.push_clip(area);
        paint(self);
        self.surface.pop_clip();
    }
}
