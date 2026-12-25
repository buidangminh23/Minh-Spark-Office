use crate::arrange::Vertical;
use crate::paginate::Frame;
use crate::sheet::Sheet;
use crate::view::{View, CANVAS_BOTTOM, CANVAS_SIDE, CANVAS_TOP, PAGE_GAP};
use std::ops::Range;

const WEB_WIDTH: f32 = 960.0;
const DRAFT_WIDTH: f32 = 1000.0;
const LEAST_WIDTH: f32 = 240.0;
const AROUND: f32 = 96.0;
const LEAST_SIDE: f32 = 16.0;
const RUN_BOTTOM: f32 = 64.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ViewMode {
    #[default]
    Pages,
    Side,
    Web,
    Draft,
}

struct Flowing {
    widest: f32,
    share: f32,
    most_side: f32,
    top: f32,
}

impl ViewMode {
    pub fn is_endless(self) -> bool {
        matches!(self, Self::Web | Self::Draft)
    }

    fn flowing(self) -> Option<Flowing> {
        match self {
            Self::Pages | Self::Side => None,
            Self::Web => Some(Flowing { widest: WEB_WIDTH, share: 0.05, most_side: 64.0, top: 32.0 }),
            Self::Draft => Some(Flowing { widest: DRAFT_WIDTH, share: 0.04, most_side: 48.0, top: 24.0 }),
        }
    }

    pub(crate) fn fit(self, sheet: &mut Sheet, seen: f32) {
        let Some(flowing) = self.flowing() else { return };
        let side = (seen * flowing.share).clamp(LEAST_SIDE, flowing.most_side);
        sheet.width = (seen - AROUND).clamp(LEAST_WIDTH, flowing.widest);
        (sheet.left, sheet.right, sheet.top, sheet.bottom) = (side, side, flowing.top, RUN_BOTTOM);
        (sheet.columns, sheet.vertical, sheet.border, sheet.numbers, sheet.mirrored) = (1, Vertical::Top, None, None, false);
    }
}

impl View {
    pub fn mode(&self) -> ViewMode {
        self.mode
    }

    pub fn set_mode(&mut self, mode: ViewMode) {
        self.mode = mode;
        self.lay_again();
    }

    pub fn shows_signs(&self) -> bool {
        self.signs
    }

    pub fn show_signs(&mut self, signs: bool) {
        self.signs = signs;
    }

    pub(crate) fn frame(&self) -> Frame {
        let (sheet, endless) = (&self.sheet, self.mode.is_endless());
        let bottom = if endless { f32::INFINITY } else { sheet.content_bottom() };
        Frame { top: sheet.top, bottom, columns: sheet.columns, first_number: sheet.first_number, endless }
    }

    pub(crate) fn paper_height(&self) -> f32 {
        if !self.mode.is_endless() {
            return self.sheet.height;
        }
        self.places.last().map_or(self.sheet.top, |place| place.y + place.height) + self.sheet.bottom
    }

    fn step(&self) -> f64 {
        f64::from(self.sheet.width + PAGE_GAP)
    }

    fn is_side(&self) -> bool {
        self.mode == ViewMode::Side
    }

    pub fn page_width_zoom(&self) -> f32 {
        if self.mode.is_endless() { self.zoom() } else { self.fitting(self.sheet.width + 2.0 * CANVAS_SIDE, f32::INFINITY) }
    }

    pub fn whole_page_zoom(&self) -> f32 {
        self.fitting(1.0, self.sheet.height + CANVAS_TOP + CANVAS_BOTTOM)
    }

    pub fn two_pages_zoom(&self) -> f32 {
        self.fitting(2.0 * (self.sheet.width + CANVAS_SIDE) + PAGE_GAP, f32::INFINITY)
    }

    pub fn extent(&self) -> (f64, f64) {
        let (width, height) = (f64::from(self.sheet.width), f64::from(self.paper_height()));
        let more = (self.page_count() - 1) as f64;
        let (across, down) = if self.is_side() { (more * self.step(), 0.0) } else { (0.0, more * (height + f64::from(PAGE_GAP))) };
        (width + across + f64::from(2.0 * CANVAS_SIDE), height + down + f64::from(CANVAS_TOP + CANVAS_BOTTOM))
    }

    pub fn current_page(&self) -> usize {
        let ((x, y), (width, height)) = (self.scrolled(), self.visible());
        self.page_at(x + width / 2.0, y + height / 2.0)
    }

    pub fn show_page(&mut self, page: usize) {
        let page = page.min(self.page_count() - 1);
        let (x, _) = self.scrolled();
        if self.is_side() {
            return self.set_scroll(self.page_left(page) - f64::from(CANVAS_SIDE), 0.0);
        }
        self.set_scroll(x, self.page_top(page) - f64::from(CANVAS_TOP));
    }

    pub(crate) fn page_at(&self, x: f64, y: f64) -> usize {
        let (past, step) = if self.is_side() { (x - self.page_left(0), self.step()) } else { (y - f64::from(CANVAS_TOP), f64::from(self.paper_height() + PAGE_GAP)) };
        ((past / step).max(0.0) as usize).min(self.page_count() - 1)
    }

    pub(crate) fn page_top(&self, page: usize) -> f64 {
        let above = if self.is_side() { 0 } else { page };
        f64::from(CANVAS_TOP) + above as f64 * f64::from(self.paper_height() + PAGE_GAP)
    }

    pub(crate) fn page_left(&self, page: usize) -> f64 {
        let extent = self.extent().0;
        let before = if self.is_side() { page as f64 * self.step() } else { 0.0 };
        (self.visible().0.max(extent) - extent) / 2.0 + f64::from(CANVAS_SIDE) + before
    }

    pub(crate) fn content_left(&self, page: usize) -> f64 {
        self.page_left(page) + f64::from(self.sheet.left_of(page))
    }

    pub(crate) fn pages_seen(&self) -> Range<usize> {
        let ((x, y), (width, height)) = (self.scrolled(), self.visible());
        self.page_at(x, y)..self.page_at(x + width, y + height) + 1
    }

    pub(crate) fn beside(&self, goal: f64, x: f64) -> f64 {
        goal + self.page_left(self.page_at(x, 0.0)) - self.page_left(self.page_at(goal, 0.0))
    }

    pub(crate) fn is_beside(&self, x: f64, other: f64) -> bool {
        self.is_side() && self.page_at(x, 0.0) != self.page_at(other, 0.0)
    }

    pub(crate) fn past_edge(&self, (x, y): (f64, f64)) -> (f64, f64) {
        if !self.is_side() {
            return (x, y);
        }
        let (page, top) = (self.page_at(x, y), self.page_top(0));
        let bottom = top + f64::from(self.sheet.height);
        if y > bottom && page + 1 < self.page_count() {
            (x + self.step(), top + f64::from(self.sheet.top))
        } else if y < top && page > 0 {
            (x - self.step(), top + f64::from(self.sheet.content_bottom()))
        } else {
            (x, y)
        }
    }

    pub fn wheel(&mut self, across: f64, down: f64) {
        if self.is_side() && down.abs() > across.abs() { self.scroll_by(down, 0.0) } else { self.scroll_by(across, down) }
    }
}
