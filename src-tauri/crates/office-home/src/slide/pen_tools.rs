use super::show_marks::{ERASER, HIGHLIGHTER, MARKER, NO_TOOL, PEN};
use super::tools::{heading, tool_row};
use crate::app::App;
use crate::{Act, PointerStep, Popup, PopupRow, SlideCursor};
use office_paint::Color;
use office_slide::{Hit, Ink, Painter, View};
use std::cell::{Cell, RefCell};

const MARKER_WIDTH: f32 = 12.0;
const USUAL_WIDTH: f32 = 3.0;
const WIDTHS: [f32; 4] = [1.0, 2.0, 4.0, 8.0];
const EVERY_POINT: f32 = f32::INFINITY;
const INK: &str = "ink";
pub(super) const PEN_COLORS: &[&str] = &["#000000", "#0078D4", "#D83B01", "#107C41", "#8E2DE2", "#F59E0B"];

pub(super) struct Pen {
    tool: Cell<i32>,
    color: Cell<Color>,
    width: Cell<f32>,
    line: RefCell<Option<Ink>>,
}

impl Default for Pen {
    fn default() -> Self {
        Self { tool: Cell::new(NO_TOOL), color: Cell::new(Color::BLACK), width: Cell::new(USUAL_WIDTH), line: RefCell::default() }
    }
}

impl App {
    pub(super) fn is_drawing(&self) -> bool {
        self.slides_screen.pen.tool.get() != NO_TOOL
    }

    pub(super) fn take_pen(&self, tool: i32) {
        self.end_text();
        self.slides_screen.pen.tool.set(tool);
        self.slides_screen.pen.line.take();
        if tool != NO_TOOL {
            self.with_deck(|deck| deck.view.select(Vec::new()));
        }
        self.slides().set_cursor(if tool == NO_TOOL { SlideCursor::Arrow } else { SlideCursor::Pen });
        self.show_deck();
    }

    pub(super) fn pen_tool(&self, name: &str, given: &str) -> bool {
        let pen = &self.slides_screen.pen;
        match (name, Color::parse(name), given.parse::<f32>()) {
            ("pen", _, Ok(tool)) => self.take_pen((tool as i32).clamp(NO_TOOL, ERASER)),
            ("pen-width", _, Ok(width)) => pen.width.set(width.clamp(WIDTHS[0], WIDTHS[3])),
            (_, Some(color), _) => {
                pen.color.set(color);
                self.take_pen(PEN);
            }
            _ => return false,
        }
        true
    }

    pub(super) fn pen_rows(&self, popup: Popup) -> Vec<PopupRow> {
        if popup != Popup::SlidePen {
            return Vec::new();
        }
        let now = self.slides_screen.pen.width.get();
        std::iter::once(heading(self.text.t("Cỡ nét"))).chain(WIDTHS.iter().map(|width| tool_row(&format!("{width}px"), &format!("pen-width:{width}"), now == *width))).collect()
    }

    pub(super) fn pen_colors(&self) -> (&'static str, Act, &'static [&'static str]) {
        ("Bảng màu mực", Act::SlideTool, PEN_COLORS)
    }

    pub(super) fn draw_on_slide(&self, step: PointerStep) {
        let pen = &self.slides_screen.pen;
        let (x, y) = self.slides_screen.pointer.get();
        let Some(at) = self.with_deck(|deck| {
            let (area, zoom) = (deck.view.slide_rect(), deck.view.zoom());
            ((x - area.x).clamp(0.0, area.width) / zoom, (y - area.y).clamp(0.0, area.height) / zoom)
        }) else {
            return;
        };
        match (step, pen.tool.get()) {
            (PointerStep::Press | PointerStep::Double, ERASER) => return self.erase_ink((x, y)),
            (PointerStep::Press | PointerStep::Double, tool) => {
                let ink = if tool == MARKER { Ink::new(HIGHLIGHTER, MARKER_WIDTH) } else { Ink::new(pen.color.get(), pen.width.get()) };
                pen.line.replace(Some(ink));
            }
            (PointerStep::Release, _) => return self.keep_ink(),
            _ => {}
        }
        if let Some(line) = pen.line.borrow_mut().as_mut() {
            line.reach(at, EVERY_POINT);
        }
        self.paint_soon();
    }

    fn keep_ink(&self) {
        let Some(ink) = self.slides_screen.pen.line.take().filter(|ink| ink.points.len() > 1) else { return self.paint_soon() };
        self.change_deck(|deck, _| {
            let id = deck.document.add_ink(deck.view.slide(), &ink)?;
            deck.view.select(vec![id]);
            Ok(())
        });
    }

    fn erase_ink(&self, (x, y): (f32, f32)) {
        let found = self.with_deck(|deck| {
            deck.view.select(Vec::new());
            let Hit::Element(id) = deck.view.hit(&deck.document, x, y) else { return None };
            deck.document.element(deck.view.slide(), &id).ok().filter(|element| element.fields.text("type").as_deref() == Some(INK)).map(|element| element.id.clone())
        });
        let Some(Some(id)) = found else { return };
        self.change_deck(|deck, _| {
            deck.view.select(vec![id]);
            deck.view.delete(&mut deck.document)
        });
    }

    pub(super) fn paint_pen(&self, painter: &mut Painter, view: &View) {
        let area = view.slide_rect();
        if let Some(line) = self.slides_screen.pen.line.borrow().as_ref() {
            line.paint(painter.surface, (area.x, area.y), view.zoom());
        }
    }
}
