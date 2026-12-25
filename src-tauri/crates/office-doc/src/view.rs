use crate::arrange::arrange;
use crate::document::{Document, Selection};
use crate::fields::Fields;
use crate::floats::Float;
use crate::flow::{Flow, Room, Tools};
use crate::format::{BlockStyle, Format};
use crate::ink::Sketch;
use crate::ledger::{Labels, MergeLook, MergeSight};
use crate::look::POINT;
use crate::node::Node;
use crate::notable::Notable;
use crate::paginate::{paginate, Frame, Place};
use crate::pictures::Pictures;
use crate::sheet::Sheet;
use crate::tree::Path;
use crate::units::{Laid, Measure};
use office_paint::{Fonts, Rect};
use std::ops::Range;
use std::sync::Arc;

pub const MIN_ZOOM: f32 = 0.25;
pub const MAX_ZOOM: f32 = 4.0;
pub const PAGE_GAP: f32 = 24.0;
const CANVAS_SIDE: f32 = 24.0;
const CANVAS_TOP: f32 = 24.0;
const CANVAS_BOTTOM: f32 = 32.0;
const REVEAL_ROOM: f64 = 32.0;
const KEPT_AROUND: usize = 12;
const BODY_FONT: &str = "Arial";
const NORMAL: &str = "normal";
const INK: &str = "ink";

pub(crate) struct Slot {
    pub node: Arc<Node>,
    pub measure: Measure,
    pub laid: Option<Laid>,
    pub notables: Vec<Notable>,
    pub labels: Labels,
    pub enters: Vec<Float>,
    pub leaves: Vec<Float>,
}

pub struct View {
    size: (f32, f32),
    zoom: f32,
    device: f32,
    scroll: (f64, f64),
    page: Option<Arc<Fields>>,
    pub(crate) sheet: Sheet,
    pub(crate) slots: Vec<Slot>,
    pub(crate) places: Vec<Place>,
    pub(crate) line_starts: Vec<usize>,
    pages: usize,
    pub(crate) reserves: Vec<f32>,
    pub(crate) pictures: Pictures,
    laid_scale: f32,
    seen: Option<u64>,
    pub(crate) title: String,
    pub(crate) marks: Vec<Selection>,
    pub(crate) current_mark: Option<usize>,
    pub(crate) upstream: bool,
    pub(crate) goal: Option<f32>,
    pub(crate) is_plain: bool,
    pub(crate) sketch: Sketch,
    pub(crate) ghost: Option<Rect>,
    pub(crate) merge: MergeSight,
}

impl View {
    pub fn new(document: &Document, fonts: &mut Fonts, title: &str) -> Self {
        let mut view = Self::unlaid(document, title);
        view.refresh(document, fonts);
        view
    }

    pub fn unlaid(document: &Document, title: &str) -> Self {
        Self {
            size: (0.0, 0.0),
            zoom: 1.0,
            device: 1.0,
            scroll: (0.0, 0.0),
            page: None,
            sheet: Sheet::read(document.page()),
            slots: Vec::new(),
            places: Vec::new(),
            line_starts: Vec::new(),
            pages: 1,
            reserves: Vec::new(),
            pictures: Pictures::default(),
            laid_scale: 1.0,
            seen: None,
            title: title.to_owned(),
            marks: Vec::new(),
            current_mark: None,
            upstream: false,
            goal: None,
            is_plain: false,
            sketch: Sketch::default(),
            ghost: None,
            merge: MergeSight::default(),
        }
    }

    pub(crate) fn look_again(&mut self) {
        self.seen = None;
    }

    pub fn refresh(&mut self, document: &Document, fonts: &mut Fonts) {
        let same_page = self.page.as_ref().is_some_and(|page| Arc::ptr_eq(page, document.page()));
        let scale = self.scale();
        if same_page && self.seen == Some(document.revision()) && self.laid_scale == scale {
            return;
        }
        let same_look = same_page || self.looks_like(document);
        if !same_page {
            self.sketch = Sketch::of(document.page());
            self.page = Some(document.page().clone());
        }
        if !same_look || self.laid_scale != scale {
            self.sheet = Sheet::read(document.page());
            self.laid_scale = scale;
            self.slots.clear();
        }
        self.seen = Some(document.revision());
        self.update_slots(document.blocks(), fonts);
        self.pictures.trim();
        self.place_and_label(document, fonts);
        self.settle();
    }

    fn looks_like(&self, document: &Document) -> bool {
        self.page.as_ref().is_some_and(|page| page.without(&[INK]) == document.page().without(&[INK]))
    }

    pub(crate) fn place_units(&mut self) {
        let sheet = &self.sheet;
        let measures: Vec<&Measure> = self.slots.iter().map(|slot| &slot.measure).collect();
        let frame = Frame { top: sheet.top, bottom: sheet.content_bottom(), columns: sheet.columns, first_number: sheet.first_number };
        (self.places, self.pages, self.reserves) = paginate(&measures, frame);
        arrange(&mut self.places, &measures, (frame, &self.reserves), (sheet.vertical, sheet.height));
        self.line_starts = sheet.numbers.map(|numbers| numbers.count(&self.places, &measures)).unwrap_or_default();
    }

    fn update_slots(&mut self, blocks: &[Arc<Node>], fonts: &mut Fonts) {
        let same = |pair: &(&Slot, &Arc<Node>)| Arc::ptr_eq(&pair.0.node, pair.1);
        let head = self.slots.iter().zip(blocks).take_while(same).count();
        let most = self.slots.len().min(blocks.len()) - head;
        let tail = self.slots.iter().rev().zip(blocks.iter().rev()).take(most).take_while(same).count();
        let old: Vec<Slot> = self.slots.splice(head..self.slots.len() - tail, []).collect();
        let changed = &blocks[head..blocks.len() - tail];
        let keep = changed.len() <= KEPT_AROUND;
        let mut old = old.into_iter();
        let mut fresh = Vec::with_capacity(changed.len());
        for node in changed {
            let enters = fresh.last().or(self.slots[..head].last()).map(|before: &Slot| before.leaves.clone()).unwrap_or_default();
            let mut slot = self.slot(node, (old.next(), enters), fonts);
            slot.laid = slot.laid.filter(|_| keep);
            fresh.push(slot);
        }
        let next = head + fresh.len();
        self.slots.splice(head..head, fresh);
        self.flow_on(next, fonts);
    }

    pub(crate) fn flow_on(&mut self, from: usize, fonts: &mut Fonts) {
        for index in from..self.slots.len() {
            let enters = index.checked_sub(1).map(|before| self.slots[before].leaves.clone()).unwrap_or_default();
            if self.slots[index].enters == enters {
                return;
            }
            let labels = self.slots[index].labels.clone();
            self.relay(index, labels, enters, fonts);
        }
    }

    pub(crate) fn lay(&mut self, node: &Arc<Node>, old: Option<Slot>, (labels, enters): (&Labels, &[Float]), fonts: &mut Fonts) -> Laid {
        let room = Room::page(self.sheet.column_width());
        let tools = Tools { sheet: &self.sheet, fonts, pictures: &mut self.pictures, labels, scale: self.laid_scale };
        let mut flow = Flow::new(tools, Path::new());
        flow.reuse(old);
        flow.floats = enters.to_vec();
        flow.node(node, &room);
        flow.finish()
    }

    pub(crate) fn ensure(&mut self, slots: Range<usize>, fonts: &mut Fonts) {
        for index in slots {
            let Some(slot) = self.slots.get(index).filter(|slot| slot.laid.is_none()) else { continue };
            let (node, labels, enters) = (slot.node.clone(), slot.labels.clone(), slot.enters.clone());
            let laid = self.lay(&node, None, (&labels, &enters), fonts);
            self.slots[index].laid = Some(laid);
        }
    }

    pub(crate) fn forget(&mut self, near: Range<usize>) {
        let near = near.start.saturating_sub(KEPT_AROUND)..near.end + KEPT_AROUND;
        for (index, slot) in self.slots.iter_mut().enumerate() {
            if !near.contains(&index) {
                slot.laid = None;
            }
        }
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.size = (width, height);
        self.settle();
    }

    pub fn set_device_scale(&mut self, scale: f32) {
        self.device = scale;
    }

    pub fn set_title(&mut self, title: &str) {
        if self.title != title {
            title.clone_into(&mut self.title);
            self.seen = None;
        }
    }

    pub fn show_merge(&mut self, values: Option<Vec<String>>, lit: bool) {
        let sight = MergeSight { values, look: if lit { MergeLook::Lit } else { MergeLook::Usual } };
        if self.merge != sight {
            self.merge = sight;
            self.seen = None;
        }
    }

    pub fn scale(&self) -> f32 {
        self.zoom * self.device
    }

    pub(crate) fn laid_scale(&self) -> f32 {
        self.laid_scale
    }

    pub fn zoom(&self) -> f32 {
        self.zoom
    }

    pub fn set_zoom(&mut self, zoom: f32) {
        let (_, height) = self.visible();
        let middle = (self.scroll.1 + height / 2.0) / self.extent().1;
        self.zoom = zoom.clamp(MIN_ZOOM, MAX_ZOOM);
        let (_, height) = self.visible();
        self.set_scroll(self.scroll.0, middle * self.extent().1 - height / 2.0);
    }

    pub fn page_width_zoom(&self) -> f32 {
        (self.size.0 / (self.sheet.width + 2.0 * CANVAS_SIDE)).clamp(MIN_ZOOM, MAX_ZOOM)
    }

    pub fn extent(&self) -> (f64, f64) {
        let pages = self.pages as f64;
        let height = pages * f64::from(self.sheet.height) + (pages - 1.0) * f64::from(PAGE_GAP);
        (f64::from(self.sheet.width + 2.0 * CANVAS_SIDE), height + f64::from(CANVAS_TOP + CANVAS_BOTTOM))
    }

    pub fn visible(&self) -> (f64, f64) {
        (f64::from(self.size.0 / self.zoom), f64::from(self.size.1 / self.zoom))
    }

    pub fn scrolled(&self) -> (f64, f64) {
        self.scroll
    }

    pub fn scroll_by(&mut self, x: f64, y: f64) {
        self.set_scroll(self.scroll.0 + x, self.scroll.1 + y);
    }

    pub fn set_scroll(&mut self, x: f64, y: f64) {
        self.scroll = (x, y);
        self.settle();
    }

    fn settle(&mut self) {
        let (extent, visible) = (self.extent(), self.visible());
        self.scroll.0 = self.scroll.0.clamp(0.0, (extent.0 - visible.0).max(0.0));
        self.scroll.1 = self.scroll.1.clamp(0.0, (extent.1 - visible.1).max(0.0));
    }

    pub(crate) fn page_fields(&self) -> Option<&Fields> {
        self.page.as_deref()
    }

    pub fn page_width(&self) -> f32 {
        self.sheet.width
    }

    pub fn page_count(&self) -> usize {
        self.pages
    }

    pub fn current_page(&self) -> usize {
        self.page_at(self.scroll.1 + self.visible().1 / 2.0)
    }

    pub fn show_page(&mut self, page: usize) {
        self.set_scroll(self.scroll.0, self.page_top(page.min(self.pages - 1)) - f64::from(CANVAS_TOP));
    }

    pub(crate) fn page_at(&self, y: f64) -> usize {
        (((y - f64::from(CANVAS_TOP)) / f64::from(self.sheet.height + PAGE_GAP)).max(0.0) as usize).min(self.pages - 1)
    }

    pub(crate) fn page_top(&self, page: usize) -> f64 {
        f64::from(CANVAS_TOP) + page as f64 * f64::from(self.sheet.height + PAGE_GAP)
    }

    pub(crate) fn page_left(&self) -> f64 {
        (self.visible().0.max(self.extent().0) - f64::from(self.sheet.width)) / 2.0
    }

    pub(crate) fn content_left(&self, page: usize) -> f64 {
        self.page_left() + f64::from(self.sheet.left_of(page))
    }

    pub(crate) fn on_screen(&self, x: f64, y: f64) -> (f32, f32) {
        ((x - self.scroll.0) as f32, (y - self.scroll.1) as f32)
    }

    pub(crate) fn off_screen(&self, x: f32, y: f32) -> (f64, f64) {
        (f64::from(x) + self.scroll.0, f64::from(y) + self.scroll.1)
    }

    pub fn font_of(&self, format: &Format) -> (String, f64) {
        let id = match &format.style {
            BlockStyle::Heading(level) => format!("h{level}"),
            BlockStyle::Named(id) => id.clone(),
            BlockStyle::Paragraph | BlockStyle::Code => NORMAL.to_owned(),
        };
        let style = self.sheet.style(&id);
        let family = format.font().or(style.font).unwrap_or_else(|| self.sheet.text.family.clone());
        let family = if family.is_empty() { BODY_FONT.to_owned() } else { family };
        let size = format.size().or(style.size.map(f64::from)).unwrap_or_else(|| f64::from(self.sheet.text.size / POINT));
        (family, size)
    }

    pub fn set_marks(&mut self, marks: Vec<Selection>, current: Option<usize>) {
        self.marks = marks;
        self.current_mark = current;
    }

    pub fn reveal(&mut self, document: &Document, fonts: &mut Fonts) {
        let Some(caret) = self.caret(document, fonts) else { return };
        let (_, height) = self.visible();
        let (top, bottom) = (f64::from(caret.y), f64::from(caret.bottom()));
        let room = REVEAL_ROOM.min(height / 4.0);
        let vertical = if top < room { top - room } else if bottom > height - room { bottom - height + room } else { 0.0 };
        self.scroll_by(self.sideways(&caret), vertical);
    }

    fn sideways(&self, caret: &Rect) -> f64 {
        let (width, _) = self.visible();
        let x = f64::from(caret.x);
        let room = REVEAL_ROOM.min(width / 4.0);
        if x < 0.0 { x - room } else if x > width - room { x - width + room } else { 0.0 }
    }
}
