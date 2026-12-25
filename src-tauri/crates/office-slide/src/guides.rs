use crate::board::{Anchor, Board, Ink};
use crate::document::SLIDE_HEIGHT;
use crate::paint::Painter;
use crate::view::View;
use office_paint::{Color, Rect};

const GRID_STEP: f32 = 20.0;
const GRID: Color = Color::rgb(203, 213, 225).with_alpha(102);
const RULER: f32 = 18.0;
const RULER_BACK: Color = Color::rgb(248, 250, 252);
const RULER_LINE: Color = Color::rgb(148, 163, 184);
const RULER_TEXT: f32 = 9.0;
const TICK: f32 = 5.0;
const ACROSS_TICKS: u8 = 10;
const DOWN_TICKS: u8 = 5;

impl View {
    pub fn paint_aids(&self, painter: &mut Painter, (grid, ruler): (bool, bool)) {
        if grid {
            self.paint_grid(painter);
        }
        if ruler {
            self.paint_rulers(painter);
        }
    }

    fn paint_grid(&self, painter: &mut Painter) {
        let (area, step) = (self.slide_rect(), GRID_STEP * self.zoom());
        let steps = |side: f32| (0..).map(move |index: u16| f32::from(index) * step).take_while(move |at| *at < side);
        for at in steps(area.width) {
            painter.surface.fill(Rect::new(area.x + at, area.y, 1.0, SLIDE_HEIGHT * self.zoom()), GRID);
        }
        for at in steps(area.height) {
            painter.surface.fill(Rect::new(area.x, area.y + at, area.width, 1.0), GRID);
        }
    }

    fn paint_rulers(&self, painter: &mut Painter) {
        let area = self.slide_rect();
        let (width, height) = self.seen_size();
        painter.surface.fill(Rect::new(0.0, 0.0, width, RULER), RULER_BACK);
        painter.surface.fill(Rect::new(0.0, 0.0, RULER, height), RULER_BACK);
        let mut board = Board { surface: painter.surface, fonts: painter.fonts, at: (0.0, 0.0), zoom: 1.0 };
        let ink = Ink::new(RULER_TEXT, RULER_LINE);
        for index in 0..=ACROSS_TICKS {
            let share = f32::from(index) / f32::from(ACROSS_TICKS);
            let x = area.x + area.width * share;
            board.surface.fill(Rect::new(x, RULER - TICK, 1.0, TICK), RULER_LINE);
            board.label(&format!("{}%", (share * 100.0).round()), ink, Anchor::Middle, (x, RULER_TEXT));
        }
        for index in 0..=DOWN_TICKS {
            let y = area.y + area.height * f32::from(index) / f32::from(DOWN_TICKS);
            board.surface.fill(Rect::new(RULER - TICK, y, TICK, 1.0), RULER_LINE);
        }
    }
}
