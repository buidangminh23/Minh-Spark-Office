use crate::art::{Art, Part};
use crate::effects::LineStyle;
use crate::inline::Picture;
use crate::paint::{paint_border, Ink, Shown, RULE, SELECTED};
use crate::turned::TurnedFrame;
use crate::units::{CellBox, Layer, Marker, MarkerShape, PieceBody, TextUnit, Underline, Words};
use office_paint::tiny_skia::{PathBuilder, Stroke, Transform};
use office_paint::{Bitmap, Color, Rect};
use std::ops::Range;
use std::sync::Arc;

const FOUND: Color = Color::rgb(0xfd, 0xe6, 0x8a);
const FOUND_NOW: Color = Color::rgb(0xf9, 0x73, 0x16);
const CHECK_SIZE: f32 = 13.0;
const CHECK_LEFT: f32 = 21.0;
const CHECK_TOP: f32 = 4.0;
const CHECK_FRAME: Color = Color::rgb(0x76, 0x76, 0x76);
const CHECK_FILL: Color = Color::rgb(0x00, 0x75, 0xff);
const LOST_PICTURE: Color = Color::rgb(0xf1, 0xf3, 0xf6);
const ASCENT: f32 = 0.905;
const CLIP_SIDE: f32 = 4096.0;
const WAVE_STEP: f32 = 3.0;
const WAVE_HEIGHT: f32 = 1.5;
const UNDER_GAP: f32 = 2.0;

fn snapped(area: Rect) -> Rect {
    Rect::new(area.x, area.y.round(), area.width, area.height.max(1.0).round())
}

impl Ink<'_, '_> {
    pub fn text(&mut self, shown: &Shown, text: &TextUnit) {
        let area = shown.rect();
        self.afloat(shown, Layer::Side);
        let split = shown.lines.len() < text.lines.len();
        if split {
            self.surface.push_clip(Rect { x: area.x - CLIP_SIDE, width: area.width + 2.0 * CLIP_SIDE, ..area });
        }
        self.words(shown, text);
        if split {
            self.surface.pop_clip();
        }
        if let Some(border) = &text.border {
            paint_border(self.surface, area, border);
        }
        if let Some(marker) = shown.unit.marker.as_ref().filter(|_| shown.lines.start == 0) {
            self.marker(marker, shown, text);
        }
    }

    fn words(&mut self, shown: &Shown, text: &TextUnit) {
        for piece in &text.pieces {
            match &piece.body {
                PieceBody::Image { picture, x, top, width, height } => {
                    self.picture(picture, Rect::new(shown.x + x, shown.y + piece.y + top, *width, *height));
                }
                PieceBody::Text(words) => self.washes(words, shown, text, piece.y),
            }
        }
        self.overlays(shown, text);
        for piece in &text.pieces {
            let PieceBody::Text(words) = &piece.body else { continue };
            let (x, y) = (shown.x + words.x, shown.y + piece.y);
            for (shadow, block) in &words.shadows {
                shadow.taps().for_each(|(right, down)| self.fonts.draw(self.surface, block, x + right, y + down));
            }
            self.fonts.draw(self.surface, &words.block, x, y);
            for (script, shift) in &words.scripts {
                self.fonts.draw(self.surface, script, x, y + shift);
            }
            words.underlines.iter().for_each(|line| self.underline(line, words, (shown, text, piece.y)));
        }
        for placed in &text.art {
            self.art(&placed.art, shown.x + placed.x, shown.y + placed.y);
        }
    }

    fn underline(&mut self, line: &Underline, words: &Words, (shown, text, top): (&Shown, &TextUnit, f32)) {
        for spot in text.lines.iter().filter(|spot| spot.top >= top) {
            let (Some(area), Some(own)) = (words.on_line(spot, line.range.clone()), words.block.layout().get(spot.line)) else { continue };
            let y = shown.y + top + own.metrics().baseline / words.block.scale() + UNDER_GAP;
            self.styled_line((shown.x + area.x, y, area.width), line);
        }
    }

    fn styled_line(&mut self, (x, y, width): (f32, f32, f32), line: &Underline) {
        let thickness = (self.surface.scale().round() as i32).max(1);
        let marks = |step: f32| (0..(width / step).ceil() as usize).map(move |index| index as f32 * step);
        match line.style {
            LineStyle::Double => [0.0, 2.0].iter().for_each(|down| self.surface.horizontal(x, y + down, width, thickness, line.color)),
            LineStyle::Thick => self.surface.horizontal(x, y, width, 2 * thickness, line.color),
            LineStyle::Dotted => marks(3.0).for_each(|at| self.surface.fill(Rect::new(x + at, y - 0.5, 1.5, 1.5), line.color)),
            LineStyle::Dashed => marks(6.0).for_each(|at| self.surface.horizontal(x + at, y, (width - at).min(4.0), thickness, line.color)),
            LineStyle::Wavy => marks(WAVE_STEP).enumerate().for_each(|(index, at)| {
                let (from, to) = if index % 2 == 0 { (y, y + WAVE_HEIGHT) } else { (y + WAVE_HEIGHT, y) };
                self.surface.line((x + at, from), (x + at + WAVE_STEP, to), 1.0, line.color);
            }),
        }
    }

    pub fn art(&mut self, art: &Art, x: f32, y: f32) {
        let moved = |area: &Rect| Rect::new(area.x + x, area.y + y, area.width, area.height);
        for part in &art.parts {
            match part {
                Part::Text { block, x: left, y: top } => self.fonts.draw(self.surface, block, x + left, y + top),
                Part::Math { block, x: left, y: top } => self.fonts.draw_math(self.surface, block, (x + left, y + top)),
                Part::Fill { area, color, radius: 0.0 } => self.surface.fill(snapped(moved(area)), *color),
                Part::Fill { area, color, radius } => self.rounded(moved(area), *radius, |ink, path| ink.surface.fill_path(path, Transform::identity(), *color)),
                Part::Frame { area, color, radius, width } => {
                    let stroke = Stroke { width: *width, ..Stroke::default() };
                    self.rounded(moved(area), *radius, |ink, path| ink.surface.stroke_path(path, Transform::identity(), &stroke, *color));
                }
                Part::Line { points, width, color } => {
                    for pair in points.windows(2) {
                        self.surface.line((x + pair[0].0, y + pair[0].1), (x + pair[1].0, y + pair[1].1), *width, *color);
                    }
                }
                Part::Polygon { points, color } => {
                    let mut path = PathBuilder::new();
                    for (index, point) in points.iter().enumerate() {
                        if index == 0 { path.move_to(x + point.0, y + point.1) } else { path.line_to(x + point.0, y + point.1) }
                    }
                    path.close();
                    if let Some(path) = path.finish() {
                        self.surface.fill_path(&path, Transform::identity(), *color);
                    }
                }
                Part::Picture { picture, area } => self.image(picture, moved(area)),
            }
        }
    }

    pub fn rounded(&mut self, area: Rect, radius: f32, draw: impl FnOnce(&mut Self, &office_paint::tiny_skia::Path)) {
        if let Some(path) = round_rect(area, radius) {
            draw(self, &path);
        }
    }

    pub fn turned(&mut self, shown: &Shown, cell: &CellBox) {
        let Some(frame) = TurnedFrame::of(cell, (f64::from(shown.x), f64::from(shown.y))) else { return };
        let (area, scale) = (frame.area(), self.surface.scale());
        let mut sheet = Bitmap::new((area.width * scale).ceil().max(1.0) as u32, (area.height * scale).ceil().max(1.0) as u32);
        let mut surface = sheet.surface(scale);
        let mut ink = Ink { fonts: self.fonts, surface: &mut surface, pictures: self.pictures, selection: self.selection, effect: self.effect, cells: self.cells.clone(), marks: self.marks, current: self.current, depth: 0 };
        for (top, unit) in &cell.units {
            let inner = Shown { unit, path: crate::tree::joined(&shown.path[..1], &unit.path), x: unit.x, y: *top, lines: unit.lines(), room: f32::MAX };
            ink.background(&inner);
            ink.foreground(&inner);
        }
        let area = Rect::new(0.0, 0.0, sheet.width() as f32 / scale, sheet.height() as f32 / scale);
        self.surface.image(&sheet, area, frame.transform(), 1.0);
    }

    fn washes(&mut self, words: &Words, shown: &Shown, text: &TextUnit, y: f32) {
        for (range, color) in &words.washes {
            for spot in text.lines.iter().filter(|spot| spot.top >= y) {
                let (Some(area), Some(line)) = (words.on_line(spot, range.clone()), words.block.layout().get(spot.line)) else { continue };
                let scale = words.block.scale();
                let (top, bottom) = (line.metrics().content_block_min_coord / scale, line.metrics().content_block_max_coord / scale);
                self.surface.fill(Rect::new(shown.x + area.x, shown.y + y + top, area.width, bottom - top), *color);
            }
        }
    }

    fn overlays(&mut self, shown: &Shown, text: &TextUnit) {
        let first = self.marks.partition_point(|mark| mark.anchor.path[..] < shown.path[..]);
        let marks = self.marks[first..].iter().take_while(|mark| mark.anchor.path == shown.path);
        let mut washes: Vec<(Range<usize>, Color)> = marks.map(|mark| (mark.anchor.offset..mark.head.offset, if Some(mark) == self.current { FOUND_NOW } else { FOUND })).collect();
        washes.extend(self.selected(&shown.path).map(|range| (range, SELECTED)));
        for (range, color) in washes {
            for area in text.covered(range, &shown.lines) {
                self.surface.fill(Rect::new(shown.x + area.x, shown.y + area.y, area.width, area.height), color);
            }
        }
    }

    pub fn image(&mut self, picture: &Arc<Picture>, area: Rect) {
        let scale = self.surface.scale();
        let size = ((area.width * scale).round().max(1.0) as u32, (area.height * scale).round().max(1.0) as u32);
        match self.pictures.bitmap(picture, size) {
            Some(bitmap) => self.surface.image(bitmap, area, Transform::identity(), 1.0),
            None => {
                self.surface.fill(area, LOST_PICTURE);
                self.surface.frame(area, 1, RULE);
            }
        }
    }

    fn marker(&mut self, marker: &Marker, shown: &Shown, text: &TextUnit) {
        let edge = shown.x - shown.unit.x + marker.edge;
        let base = shown.y + text.baseline();
        let ascent = (marker.size * ASCENT).round();
        let offset = (ascent * 2.0 / 3.0).floor();
        let size = ((offset + 1.0) / 2.0).floor();
        let area = Rect::new(edge - offset - 8.0, base - ascent + (3.0 * (ascent - offset) / 2.0).floor(), size, size);
        match &marker.shape {
            MarkerShape::Disc => self.oval(area, marker.color, false),
            MarkerShape::Circle => self.oval(area, marker.color, true),
            MarkerShape::Square => self.surface.fill(area, marker.color),
            MarkerShape::Check(on) => self.check(Rect::new(edge - CHECK_LEFT, shown.y + CHECK_TOP, CHECK_SIZE, CHECK_SIZE), *on),
            MarkerShape::Text(block) => {
                let own = block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / block.scale());
                self.fonts.draw(self.surface, block, edge - block.layout().full_width() / block.scale(), base - own);
            }
        }
    }

    fn oval(&mut self, area: Rect, color: Color, hollow: bool) {
        let mut path = PathBuilder::new();
        path.push_circle(area.x + area.width / 2.0, area.y + area.height / 2.0, area.width / 2.0);
        let Some(path) = path.finish() else { return };
        if hollow {
            self.surface.stroke_path(&path, Transform::identity(), &Stroke { width: 1.0, ..Stroke::default() }, color);
        } else {
            self.surface.fill_path(&path, Transform::identity(), color);
        }
    }

    fn check(&mut self, area: Rect, on: bool) {
        self.surface.fill(area, if on { CHECK_FILL } else { Color::WHITE });
        self.surface.frame(area, 1, if on { CHECK_FILL } else { CHECK_FRAME });
        if on {
            self.surface.line((area.x + 3.0, area.y + 6.5), (area.x + 5.5, area.y + 9.5), 2.0, Color::WHITE);
            self.surface.line((area.x + 5.0, area.y + 9.5), (area.x + 10.0, area.y + 3.5), 2.0, Color::WHITE);
        }
    }
}

impl TextUnit {
    fn baseline(&self) -> f32 {
        let Some(piece) = self.pieces.first() else { return 0.0 };
        match &piece.body {
            PieceBody::Text(words) => piece.y + words.block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / words.block.scale()),
            PieceBody::Image { .. } => piece.y + piece.height,
        }
    }
}

pub fn round_rect(area: Rect, radius: f32) -> Option<office_paint::tiny_skia::Path> {
    let radius = radius.min(area.width / 2.0).min(area.height / 2.0).max(0.0);
    let (left, top, right, bottom) = (area.x, area.y, area.right(), area.bottom());
    let mut path = PathBuilder::new();
    path.move_to(left + radius, top);
    path.line_to(right - radius, top);
    path.quad_to(right, top, right, top + radius);
    path.line_to(right, bottom - radius);
    path.quad_to(right, bottom, right - radius, bottom);
    path.line_to(left + radius, bottom);
    path.quad_to(left, bottom, left, bottom - radius);
    path.line_to(left, top + radius);
    path.quad_to(left, top, left + radius, top);
    path.close();
    path.finish()
}
