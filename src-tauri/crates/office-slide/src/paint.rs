use crate::document::{Document, SLIDE_HEIGHT};
use crate::element::Element;
use crate::error::SlideError;
use crate::gestures::{turned, Handle, ROTATE_DISTANCE};
use crate::pictures::Pictures;
use crate::scene::Scene;
use crate::text::Page;
use crate::view::{Seen, View};
use office_paint::tiny_skia::{PathBuilder, Stroke, StrokeDash, Transform};
use office_paint::{Bitmap, Color, Fonts, Rect, Surface};

const CANVAS: Color = Color::rgb(230, 230, 230);
const ACCENT: Color = Color::rgb(216, 59, 1);
const FRAME: Color = Color::rgb(100, 116, 139);
const GUIDE: Color = Color::rgb(6, 182, 212);
const MARQUEE: Color = ACCENT.with_alpha(20);
const SELECTED_TEXT: Color = Color::rgb(0, 120, 215).with_alpha(77);
const EDGE: Color = Color::BLACK.with_alpha(14);
const EDGE_RINGS: u8 = 10;
const HANDLE_RADIUS: f32 = 4.5;
const ROTATE_RADIUS: f32 = 6.0;
const OUTLINE_GAP: f32 = 2.0;
const DASH: (f32, f32) = (4.0, 3.0);

pub struct Painter<'a, 'b> {
    pub document: &'a Document,
    pub fonts: &'a mut Fonts,
    pub pictures: &'a mut Pictures,
    pub surface: &'a mut Surface<'b>,
}

pub fn paint_slide(painter: &mut Painter, index: usize, area: Rect) -> Result<(), SlideError> {
    let slide = painter.document.slide(index)?;
    let width = painter.document.aspect().width();
    let ratio = painter.surface.scale();
    let zoom = (area.width / width).min(area.height / SLIDE_HEIGHT);
    let size = ((width * zoom * ratio).round().max(1.0), (SLIDE_HEIGHT * zoom * ratio).round().max(1.0));
    let mut bitmap = Bitmap::new(size.0 as u32, size.1 as u32);
    let page = Page { index, width, scale: size.0 / width };
    let mut scene = Scene { document: painter.document, fonts: painter.fonts, pictures: painter.pictures, page, editing: None };
    scene.paint(&mut bitmap.surface(page.scale), (0.0, 0.0), slide);
    let left = area.x + (area.width - size.0 / ratio) / 2.0;
    let top = area.y + (area.height - size.1 / ratio) / 2.0;
    painter.surface.copy((left * ratio).round() as i32, (top * ratio).round() as i32, bitmap.width(), bitmap.pixels());
    Ok(())
}

impl View {
    pub fn paint(&mut self, painter: &mut Painter) -> Result<(), SlideError> {
        painter.surface.fill(Rect::new(0.0, 0.0, self.size.0, self.size.1), CANVAS);
        self.paint_edge(painter.surface);
        self.paint_page(painter)?;
        self.paint_chrome(painter)
    }

    fn paint_edge(&self, surface: &mut Surface) {
        let area = self.slide_rect();
        for ring in 1..=EDGE_RINGS {
            let grown = f32::from(ring);
            surface.fill(Rect::new(area.x - grown, area.y - grown + 3.0, area.width + grown * 2.0, area.height + grown * 2.0), EDGE.with_alpha(EDGE.alpha - ring));
        }
    }

    fn paint_page(&mut self, painter: &mut Painter) -> Result<(), SlideError> {
        let ratio = painter.surface.scale();
        let area = self.slide_rect();
        let seen = area.intersect(&Rect::new(0.0, 0.0, self.size.0, self.size.1));
        if seen.is_empty() {
            return Ok(());
        }
        let device = |value: f32| (value * ratio).round() as i32;
        let (left, top) = (device(seen.x), device(seen.y));
        let size = ((device(seen.right()) - left).max(1) as u32, (device(seen.bottom()) - top).max(1) as u32);
        let key = Seen {
            slide: self.slide,
            revision: painter.document.revision(),
            scale: self.zoom() * ratio,
            offset: (device(area.x) - left, device(area.y) - top),
            size,
            editing: self.editing.as_ref().map(|editing| editing.id.clone()),
            tone: self.tone(),
        };
        if self.shown.as_ref().is_none_or(|(shown, _)| *shown != key) {
            let bitmap = self.render(painter, &key)?;
            self.shown = Some((key, bitmap));
        }
        if let Some((_, bitmap)) = &self.shown {
            painter.surface.copy(left, top, bitmap.width(), bitmap.pixels());
        }
        Ok(())
    }

    fn render(&self, painter: &mut Painter, key: &Seen) -> Result<Bitmap, SlideError> {
        let slide = painter.document.slide(self.slide)?;
        let mut bitmap = Bitmap::new(key.size.0, key.size.1);
        let page = Page { scale: key.scale, ..self.page() };
        let mut scene = Scene { document: painter.document, fonts: painter.fonts, pictures: painter.pictures, page, editing: key.editing.as_ref() };
        scene.paint(&mut bitmap.surface(key.scale), (key.offset.0 as f32 / key.scale, key.offset.1 as f32 / key.scale), slide);
        Ok(key.tone.applied(bitmap))
    }

    fn paint_chrome(&self, painter: &mut Painter) -> Result<(), SlideError> {
        let slide = painter.document.slide(self.slide)?;
        for line in self.selected_lines(painter.document, painter.fonts)? {
            painter.surface.fill(line, SELECTED_TEXT);
        }
        if let Some(cells) = self.picked_cells(painter.document, painter.fonts) {
            painter.surface.fill(cells, SELECTED_TEXT);
        }
        let chosen: Vec<&Element> = slide.elements.iter().filter(|element| self.selection.contains(&element.id) && !element.is_hidden()).map(AsRef::as_ref).collect();
        let single = chosen.len() == 1;
        for element in &chosen {
            self.paint_outline(painter.surface, element, single);
        }
        if let Some(whole) = chosen.iter().map(|element| self.area_of(element)).reduce(joined).filter(|_| !single) {
            outline(painter.surface, whole, (whole, 0.0), 1.0, FRAME, true);
        }
        if let Some(element) = self.single(painter.document).filter(|_| self.editing.is_none()) {
            self.paint_handles(painter.surface, element);
        }
        self.paint_guides(painter.surface);
        if let Some(caret) = self.caret(painter.document, painter.fonts)? {
            let ink = self.editing.as_ref().and_then(|editing| slide.element(&editing.id).ok()).map_or(Color::BLACK, |element| crate::text::style_of(element).color);
            painter.surface.fill(caret, ink);
        }
        Ok(())
    }

    fn paint_outline(&self, surface: &mut Surface, element: &Element, single: bool) {
        let area = self.area_of(element);
        let grown = Rect::new(area.x - OUTLINE_GAP, area.y - OUTLINE_GAP, area.width + OUTLINE_GAP * 2.0, area.height + OUTLINE_GAP * 2.0);
        outline(surface, grown, (area, element.rotation() as f32), if single { 2.0 } else { 1.5 }, ACCENT, single);
    }

    fn paint_handles(&self, surface: &mut Surface, element: &Element) {
        let area = self.area_of(element);
        let center = (area.x + area.width / 2.0, area.y + area.height / 2.0);
        let place = |x: f32, y: f32| turned((x, y), center, element.rotation() as f32);
        let top = place(center.0, area.y - ROTATE_DISTANCE);
        surface.line(place(center.0, area.y), top, 1.0, ACCENT);
        knob(surface, top, ROTATE_RADIUS, 2.0);
        for handle in Handle::ALL {
            let (across, down) = handle.place();
            knob(surface, place(area.x + area.width * across, area.y + area.height * down), HANDLE_RADIUS, 1.5);
        }
    }

    fn paint_guides(&self, surface: &mut Surface) {
        let area = self.slide_rect();
        if self.guides.vertical {
            surface.fill(Rect::new(area.x + area.width / 2.0 - 0.75, area.y, 1.5, area.height), GUIDE);
        }
        if self.guides.horizontal {
            surface.fill(Rect::new(area.x, area.y + area.height / 2.0 - 0.75, area.width, 1.5), GUIDE);
        }
        if let Some(marquee) = self.marquee() {
            surface.fill(marquee, MARQUEE);
            surface.frame(marquee, 1, ACCENT);
        }
    }
}

fn joined(one: Rect, two: Rect) -> Rect {
    let (x, y) = (one.x.min(two.x), one.y.min(two.y));
    Rect::new(x, y, one.right().max(two.right()) - x, one.bottom().max(two.bottom()) - y)
}

fn outline(surface: &mut Surface, area: Rect, (around, degrees): (Rect, f32), width: f32, color: Color, dashed: bool) {
    let center = (around.x + around.width / 2.0, around.y + around.height / 2.0);
    let corners = [(area.x, area.y), (area.right(), area.y), (area.right(), area.bottom()), (area.x, area.bottom())].map(|corner| turned(corner, center, degrees));
    let mut path = PathBuilder::new();
    path.move_to(corners[0].0, corners[0].1);
    corners[1..].iter().for_each(|corner| path.line_to(corner.0, corner.1));
    path.close();
    let dash = if dashed { StrokeDash::new(vec![DASH.0, DASH.1], 0.0) } else { None };
    if let Some(path) = path.finish() {
        surface.stroke_path(&path, Transform::identity(), &Stroke { width, dash, ..Stroke::default() }, color);
    }
}

fn knob(surface: &mut Surface, center: (f32, f32), radius: f32, border: f32) {
    let Some(circle) = PathBuilder::from_circle(center.0, center.1, radius - border / 2.0) else { return };
    surface.fill_path(&circle, Transform::identity(), Color::WHITE);
    surface.stroke_path(&circle, Transform::identity(), &Stroke { width: border, ..Stroke::default() }, ACCENT);
}
