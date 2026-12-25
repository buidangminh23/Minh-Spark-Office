use crate::arrange::{clamped_shift, tenth, Shifts};
use crate::clones::Clip;
use crate::document::{Document, Focus, Grouping, SLIDE_HEIGHT};
use crate::editing::Editing;
use crate::element::{ElementId, Frame};
use crate::error::SlideError;
use crate::gestures::{Gesture, Guides};
use crate::slide::Slide;
use crate::text::Page;
use crate::tone::Tone;
use office_paint::{Bitmap, Rect};

pub const PADDING: f32 = 32.0;
pub const SMALLEST_ZOOM: f32 = 0.15;
pub const LARGEST_ZOOM: f32 = 4.0;
const LARGEST_FIT: f32 = 2.0;
const ZOOM_STEP: f32 = 1.1;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seen {
    pub slide: usize,
    pub revision: u64,
    pub scale: f32,
    pub offset: (i32, i32),
    pub size: (u32, u32),
    pub editing: Option<ElementId>,
    pub tone: Tone,
}

pub struct View {
    pub(crate) slide: usize,
    pub(crate) size: (f32, f32),
    zoom: Option<f32>,
    scroll: (f32, f32),
    pub(crate) page_width: f32,
    pub(crate) ratio: f32,
    pub(crate) selection: Vec<ElementId>,
    pub(crate) editing: Option<Editing>,
    pub(crate) gesture: Option<Gesture>,
    pub(crate) guides: Guides,
    pub(crate) shown: Option<(Seen, Bitmap)>,
    tone: Tone,
}

impl View {
    pub fn new(document: &Document) -> Self {
        Self {
            slide: 0,
            size: (0.0, 0.0),
            zoom: None,
            scroll: (0.0, 0.0),
            page_width: document.aspect().width(),
            ratio: 1.0,
            selection: Vec::new(),
            editing: None,
            gesture: None,
            guides: Guides::default(),
            shown: None,
            tone: Tone::default(),
        }
    }

    pub fn tone(&self) -> Tone {
        self.tone
    }

    pub fn set_tone(&mut self, tone: Tone) {
        self.tone = tone;
    }

    pub fn resize(&mut self, width: f32, height: f32, display_scale: f32) {
        self.size = (width, height);
        self.ratio = display_scale;
        self.scroll_by(0.0, 0.0);
    }

    pub fn rest(&mut self) {
        self.shown = None;
    }

    pub fn zoom(&self) -> f32 {
        self.zoom.unwrap_or_else(|| {
            let across = (self.size.0 - PADDING * 2.0) / self.page_width;
            let down = (self.size.1 - PADDING * 2.0) / SLIDE_HEIGHT;
            ((across.min(down) * 100.0).floor() / 100.0).clamp(SMALLEST_ZOOM, LARGEST_FIT)
        })
    }

    pub fn is_fitted(&self) -> bool {
        self.zoom.is_none()
    }

    pub fn set_zoom(&mut self, zoom: Option<f32>) {
        self.zoom = zoom.map(|zoom| zoom.clamp(SMALLEST_ZOOM, LARGEST_ZOOM));
        self.scroll_by(0.0, 0.0);
    }

    pub fn zoom_by(&mut self, steps: f32, x: f32, y: f32) {
        let (across, down) = self.to_slide(x, y);
        self.set_zoom(Some(self.zoom() * ZOOM_STEP.powf(steps)));
        let corner = self.slide_rect();
        let zoom = self.zoom();
        self.scroll_by(corner.x + across as f32 / 100.0 * self.page_width * zoom - x, corner.y + down as f32 / 100.0 * SLIDE_HEIGHT * zoom - y);
    }

    pub fn full_size(&self) -> (f32, f32) {
        let zoom = self.zoom();
        ((self.page_width * zoom + PADDING * 2.0).max(self.size.0), (SLIDE_HEIGHT * zoom + PADDING * 2.0).max(self.size.1))
    }

    pub fn scroll(&self) -> (f32, f32) {
        self.scroll
    }

    pub fn scroll_by(&mut self, across: f32, down: f32) {
        self.scroll_to(self.scroll.0 + across, self.scroll.1 + down);
    }

    pub fn scroll_to(&mut self, x: f32, y: f32) {
        let full = self.full_size();
        self.scroll = (x.clamp(0.0, full.0 - self.size.0), y.clamp(0.0, full.1 - self.size.1));
    }

    pub(crate) fn seen_size(&self) -> (f32, f32) {
        self.size
    }

    pub fn slide_rect(&self) -> Rect {
        let (full, zoom) = (self.full_size(), self.zoom());
        let (width, height) = (self.page_width * zoom, SLIDE_HEIGHT * zoom);
        Rect::new((full.0 - width) / 2.0 - self.scroll.0, (full.1 - height) / 2.0 - self.scroll.1, width, height)
    }

    pub fn to_slide(&self, x: f32, y: f32) -> (f64, f64) {
        let area = self.slide_rect();
        (f64::from((x - area.x) / area.width) * 100.0, f64::from((y - area.y) / area.height) * 100.0)
    }

    pub(crate) fn page(&self) -> Page {
        Page { index: self.slide, width: self.page_width, scale: self.zoom() * self.ratio }
    }

    pub fn slide(&self) -> usize {
        self.slide
    }

    pub fn show_slide(&mut self, document: &mut Document, slide: usize) {
        document.close_group();
        self.page_width = document.aspect().width();
        self.slide = slide.min(document.slide_count() - 1);
        self.select(Vec::new());
    }

    pub fn selection(&self) -> &[ElementId] {
        &self.selection
    }

    pub fn select(&mut self, ids: Vec<ElementId>) {
        self.selection = ids;
        self.editing = None;
        self.gesture = None;
        self.guides = Guides::default();
    }

    pub fn select_all(&mut self, document: &Document) -> Result<(), SlideError> {
        let ids = document.slide(self.slide)?.elements.iter().filter(|element| !element.is_hidden()).map(|element| element.id.clone()).collect();
        self.select(ids);
        Ok(())
    }

    pub fn select_next(&mut self, document: &Document, backwards: bool) -> Result<(), SlideError> {
        let slide = document.slide(self.slide)?;
        let shown: Vec<&ElementId> = slide.elements.iter().filter(|element| !element.is_hidden()).map(|element| &element.id).collect();
        if shown.is_empty() {
            return Ok(());
        }
        let at = self.selection.last().and_then(|id| shown.iter().position(|shown| *shown == id));
        let next = match (at, backwards) {
            (Some(at), false) => (at + 1) % shown.len(),
            (Some(at), true) => (at + shown.len() - 1) % shown.len(),
            (None, false) => 0,
            (None, true) => shown.len() - 1,
        };
        let id = shown[next].clone();
        self.select(slide.with_groups(&[id]));
        Ok(())
    }

    pub fn follow(&mut self, document: &Document, focus: Focus) {
        self.slide = focus.slide.min(document.slide_count() - 1);
        self.page_width = document.aspect().width();
        self.select(focus.elements);
    }

    pub fn undo(&mut self, document: &mut Document) {
        if let Some(focus) = document.undo() {
            self.follow(document, focus);
        }
    }

    pub fn redo(&mut self, document: &mut Document) {
        if let Some(focus) = document.redo() {
            self.follow(document, focus);
        }
    }

    pub(crate) fn frames(&self, slide: &Slide) -> Vec<(ElementId, Frame)> {
        slide.elements.iter().filter(|element| self.selection.contains(&element.id)).map(|element| (element.id.clone(), element.frame())).collect()
    }

    pub fn nudge(&mut self, document: &mut Document, across: f64, down: f64) -> Result<(), SlideError> {
        let frames: Vec<_> = document.slide(self.slide)?.elements.iter().filter(|element| self.selection.contains(&element.id) && !element.is_locked()).map(|element| (element.id.clone(), element.frame())).collect();
        let Some(frame) = Frame::around(frames.iter().map(|(_, frame)| *frame)) else { return Ok(()) };
        let shift = (clamped_shift(frame.x, frame.width, across), clamped_shift(frame.y, frame.height, down));
        let shifts: Shifts = frames.into_iter().map(|(id, _)| (id, (tenth(shift.0), tenth(shift.1)))).collect();
        document.shift(Grouping::Nudge(self.selection.clone()), self.slide, &shifts)
    }

    pub fn delete(&mut self, document: &mut Document) -> Result<(), SlideError> {
        document.delete(self.slide, &self.selection)?;
        self.select(Vec::new());
        Ok(())
    }

    pub fn paste(&mut self, document: &mut Document, clip: &Clip) -> Result<(), SlideError> {
        let ids = document.paste(self.slide, clip)?;
        self.select(ids);
        Ok(())
    }

    pub fn duplicate(&mut self, document: &mut Document) -> Result<(), SlideError> {
        let ids = document.duplicate(self.slide, &self.selection)?;
        self.select(ids);
        Ok(())
    }
}
