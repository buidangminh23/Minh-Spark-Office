use crate::render::{Area, Request, Turn};
use office_paint::Rect;

const GAP: f32 = 20.0;
const PADDING: f32 = 24.0;
const PAGE_TOP_GAP: f32 = 16.0;
const SMALLEST_FIT: f32 = 10.0;
const SMALLEST_ZOOM: f32 = 50.0;
const LARGEST_ZOOM: f32 = 200.0;
const ZOOM_STEP: f32 = 10.0;
const ACTUAL: f32 = 100.0;
const WHOLE_PAGE_PIXELS: u64 = 4_000_000;
const MARGIN_SHARE: f32 = 0.25;
const CURRENT_LINE: f32 = 0.3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    pub page: usize,
    pub rect: Rect,
}

pub struct View {
    sizes: Vec<(f32, f32)>,
    tops: Vec<f32>,
    zoom: Option<f32>,
    fit: f32,
    turn: Turn,
    width: f32,
    height: f32,
    x: f32,
    y: f32,
}

impl View {
    pub fn new(sizes: &[(f32, f32)]) -> Self {
        let mut view = Self { sizes: sizes.to_vec(), tops: Vec::new(), zoom: None, fit: ACTUAL, turn: Turn::None, width: 0.0, height: 0.0, x: 0.0, y: 0.0 };
        view.arrange();
        view
    }

    fn scale(&self) -> f32 {
        self.zoom() / ACTUAL
    }

    fn arrange(&mut self) {
        let mut widths: Vec<f32> = self.sizes.iter().map(|size| self.turn.size(*size).0).collect();
        widths.sort_by(f32::total_cmp);
        let typical = widths.get(widths.len() / 2).copied().unwrap_or(1.0);
        self.fit = if self.width > 0.0 { ((self.width - 2.0 * PADDING) / typical * ACTUAL).floor().clamp(SMALLEST_FIT, ACTUAL) } else { ACTUAL };
        let scale = self.scale();
        let mut top = PADDING;
        self.tops = Vec::with_capacity(self.sizes.len());
        for size in &self.sizes {
            self.tops.push(top);
            top += self.turn.size(*size).1 * scale + GAP;
        }
        self.scroll_by(0.0, 0.0);
    }

    fn keeping_place(&mut self, change: impl FnOnce(&mut Self)) {
        let page = self.current();
        let height = self.rect_of(page).height.max(1.0);
        let into = (self.y - self.tops.get(page).copied().unwrap_or_default()) / height;
        change(self);
        self.arrange();
        self.y = self.tops.get(page).copied().unwrap_or_default() + into * self.rect_of(page).height;
        self.scroll_by(0.0, 0.0);
    }

    pub fn show_pages(&mut self, sizes: &[(f32, f32)]) {
        self.sizes = sizes.to_vec();
        self.arrange();
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.keeping_place(|view| (view.width, view.height) = (width, height));
    }

    pub fn zoom(&self) -> f32 {
        self.zoom.unwrap_or(self.fit)
    }

    pub fn is_fitted(&self) -> bool {
        self.zoom.is_none()
    }

    pub fn set_zoom(&mut self, zoom: Option<f32>) {
        self.keeping_place(|view| view.zoom = zoom);
    }

    pub fn zoom_by(&mut self, steps: f32) {
        let now = self.zoom();
        let next = (now + steps * ZOOM_STEP).clamp(SMALLEST_ZOOM.min(now), LARGEST_ZOOM.max(now));
        self.set_zoom(Some(next));
    }

    pub fn turn(&self) -> Turn {
        self.turn
    }

    pub fn set_turn(&mut self, turn: Turn) {
        self.keeping_place(|view| view.turn = turn);
    }

    pub fn pages(&self) -> usize {
        self.sizes.len()
    }

    pub fn full_size(&self) -> (f32, f32) {
        let scale = self.scale();
        let widest = self.sizes.iter().map(|size| self.turn.size(*size).0 * scale).fold(0.0, f32::max);
        let last = self.sizes.len().saturating_sub(1);
        let bottom = self.tops.last().copied().unwrap_or_default() + self.sizes.get(last).map_or(0.0, |size| self.turn.size(*size).1 * scale);
        (widest + 2.0 * PADDING, bottom + PADDING)
    }

    pub fn offset(&self) -> (f32, f32) {
        (self.x, self.y)
    }

    pub fn size(&self) -> (f32, f32) {
        (self.width, self.height)
    }

    pub fn scroll_by(&mut self, across: f32, down: f32) {
        self.scroll_to(self.x + across, self.y + down);
    }

    pub fn scroll_to(&mut self, x: f32, y: f32) {
        let (width, height) = self.full_size();
        self.x = x.clamp(0.0, (width - self.width).max(0.0));
        self.y = y.clamp(0.0, (height - self.height).max(0.0));
    }

    pub fn rect_of(&self, page: usize) -> Rect {
        let Some(size) = self.sizes.get(page) else { return Rect::default() };
        let (width, height) = self.turn.size(*size);
        let (width, height) = (width * self.scale(), height * self.scale());
        let room = self.full_size().0.max(self.width);
        Rect::new((room - width) / 2.0 - self.x, self.tops[page] - self.y, width, height)
    }

    pub fn current(&self) -> usize {
        let line = self.y + self.height * CURRENT_LINE;
        let page = self.tops.partition_point(|top| *top <= line).saturating_sub(1);
        if self.y > 0.0 && self.y + 1.0 >= self.full_size().1 - self.height { self.last_seen().max(page) } else { page }
    }

    fn last_seen(&self) -> usize {
        let end = self.y + self.height;
        self.tops.partition_point(|top| *top < end - GAP).saturating_sub(1)
    }

    pub fn go_to(&mut self, page: usize) {
        if let Some(top) = self.tops.get(page).copied() {
            self.scroll_to(self.x, top - PAGE_TOP_GAP);
        }
    }

    pub fn spots(&self) -> Vec<Spot> {
        let first = self.tops.partition_point(|top| *top <= self.y).saturating_sub(1);
        (first..self.sizes.len()).map(|page| Spot { page, rect: self.rect_of(page) }).take_while(|spot| spot.rect.y < self.height).filter(|spot| spot.rect.bottom() > 0.0).collect()
    }

    pub fn request(&self, spot: Spot, ratio: f32) -> Request {
        let pixels = |length: f32| (length * ratio).round().max(1.0) as u32;
        let (width, height) = (pixels(spot.rect.width), pixels(spot.rect.height));
        let area = if u64::from(width) * u64::from(height) <= WHOLE_PAGE_PIXELS { Area { left: 0, top: 0, width, height } } else { self.near(spot.rect, ratio, (width, height)) };
        Request { page: spot.page, width, height, turn: self.turn, area }
    }

    pub fn seen(&self, spot: Spot, ratio: f32) -> Area {
        let full = ((spot.rect.width * ratio).round().max(1.0) as u32, (spot.rect.height * ratio).round().max(1.0) as u32);
        self.part(spot.rect, ratio, full, 0.0)
    }

    fn near(&self, rect: Rect, ratio: f32, full: (u32, u32)) -> Area {
        self.part(rect, ratio, full, MARGIN_SHARE)
    }

    fn part(&self, rect: Rect, ratio: f32, full: (u32, u32), margin: f32) -> Area {
        let span = |start: f32, view: f32, full: u32| {
            let from = ((-start - view * margin) * ratio).floor().clamp(0.0, full as f32 - 1.0) as u32;
            let to = ((view * (1.0 + margin) - start) * ratio).ceil().clamp(from as f32 + 1.0, full as f32) as u32;
            (from, to - from)
        };
        let ((left, width), (top, height)) = (span(rect.x, self.width, full.0), span(rect.y, self.height, full.1));
        Area { left, top, width, height }
    }
}
