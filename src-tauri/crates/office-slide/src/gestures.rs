use crate::arrange::{clamped_shift, tenth, Shifts};
use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Frame, Kind};
use crate::error::SlideError;
use crate::scene::box_of;
use crate::shape_paint::line_thickness;
use crate::view::View;
use office_paint::{Fonts, Rect};

const SLOP: f32 = 3.0;
const SNAP: f64 = 1.5;
const SMALLEST: f64 = 5.0;
const SMALLEST_MARQUEE: f64 = 1.0;
const TURN_STEP: f64 = 15.0;
pub(crate) const HANDLE_REACH: f32 = 7.0;
pub(crate) const ROTATE_DISTANCE: f32 = 21.0;
const LINE_REACH: f32 = 6.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handle {
    TopLeft,
    Top,
    TopRight,
    Right,
    BottomRight,
    Bottom,
    BottomLeft,
    Left,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Hit {
    Outside,
    Slide,
    Element(ElementId),
    Text(ElementId),
    Resize(Handle),
    Rotate,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Guides {
    pub vertical: bool,
    pub horizontal: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pointer {
    pub x: f32,
    pub y: f32,
    pub extend: bool,
    pub clicks: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Gesture {
    Move { from: (f32, f32), frames: Vec<(ElementId, Frame)>, moved: bool },
    Resize { from: (f32, f32), id: ElementId, handle: Handle, frame: Frame },
    Rotate { id: ElementId },
    Marquee { from: (f64, f64), to: (f64, f64), kept: Vec<ElementId> },
    Text,
}

impl Handle {
    pub const ALL: [Self; 8] = [Self::TopLeft, Self::Top, Self::TopRight, Self::Right, Self::BottomRight, Self::Bottom, Self::BottomLeft, Self::Left];

    pub(crate) fn place(self) -> (f32, f32) {
        match self {
            Self::TopLeft => (0.0, 0.0),
            Self::Top => (0.5, 0.0),
            Self::TopRight => (1.0, 0.0),
            Self::Right => (1.0, 0.5),
            Self::BottomRight => (1.0, 1.0),
            Self::Bottom => (0.5, 1.0),
            Self::BottomLeft => (0.0, 1.0),
            Self::Left => (0.0, 0.5),
        }
    }
}

pub(crate) fn turned(point: (f32, f32), around: (f32, f32), degrees: f32) -> (f32, f32) {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let (x, y) = (point.0 - around.0, point.1 - around.1);
    (around.0 + cos * x - sin * y, around.1 + sin * x + cos * y)
}

fn middle(area: Rect) -> (f32, f32) {
    (area.x + area.width / 2.0, area.y + area.height / 2.0)
}

fn is_near(one: (f32, f32), two: (f32, f32), reach: f32) -> bool {
    (one.0 - two.0).abs() <= reach && (one.1 - two.1).abs() <= reach
}

fn stretched(start: f64, size: f64, delta: f64, side: f32) -> (f64, f64) {
    if side == 1.0 {
        return (start, (size + delta).max(SMALLEST));
    }
    if side == 0.0 {
        let size_now = (size - delta).max(SMALLEST);
        return (start + size - size_now, size_now);
    }
    (start, size)
}

impl View {
    pub fn area_of(&self, element: &Element) -> Rect {
        let (slide, zoom) = (self.slide_rect(), self.zoom());
        let area = box_of(element, self.page_width);
        Rect::new(slide.x + area.x * zoom, slide.y + area.y * zoom, area.width * zoom, area.height * zoom)
    }

    pub(crate) fn unturned(&self, element: &Element, x: f32, y: f32) -> (f32, f32) {
        turned((x, y), middle(self.area_of(element)), -element.rotation() as f32)
    }

    fn covers(&self, element: &Element, x: f32, y: f32) -> bool {
        let area = self.area_of(element);
        let (x, y) = self.unturned(element, x, y);
        if element.is_line() {
            let reach = LINE_REACH.max(line_thickness(element) * self.zoom());
            return area.x - reach <= x && x <= area.right() + reach && (y - middle(area).1).abs() <= reach;
        }
        area.contains(x, y)
    }

    fn handle_at(&self, element: &Element, x: f32, y: f32) -> Option<Hit> {
        let area = self.area_of(element);
        let point = self.unturned(element, x, y);
        if is_near(point, (area.x + area.width / 2.0, area.y - ROTATE_DISTANCE), HANDLE_REACH) {
            return Some(Hit::Rotate);
        }
        let near = |handle: &Handle| {
            let (across, down) = handle.place();
            is_near(point, (area.x + area.width * across, area.y + area.height * down), HANDLE_REACH)
        };
        Handle::ALL.into_iter().find(near).map(Hit::Resize)
    }

    pub(crate) fn single<'a>(&self, document: &'a Document) -> Option<&'a Element> {
        let [id] = &self.selection[..] else { return None };
        document.element(self.slide, id).ok().map(AsRef::as_ref).filter(|element| !element.is_locked() && !element.is_hidden())
    }

    pub fn hit(&self, document: &Document, x: f32, y: f32) -> Hit {
        let handle = self.single(document).filter(|_| self.editing.is_none()).and_then(|element| self.handle_at(element, x, y));
        if let Some(handle) = handle {
            return handle;
        }
        let Ok(slide) = document.slide(self.slide) else { return Hit::Outside };
        let under = slide.stacked().into_iter().rev().find(|element| self.covers(element, x, y));
        match under {
            Some(element) if self.editing.as_ref().is_some_and(|editing| editing.id == element.id) => Hit::Text(element.id.clone()),
            Some(element) => Hit::Element(element.id.clone()),
            None if self.slide_rect().contains(x, y) => Hit::Slide,
            None => Hit::Outside,
        }
    }

    pub fn press(&mut self, document: &mut Document, fonts: &mut Fonts, pointer: Pointer) -> Result<Hit, SlideError> {
        let hit = self.hit(document, pointer.x, pointer.y);
        document.close_group();
        match &hit {
            Hit::Text(id) => {
                let is_cell = self.editing.as_ref().is_some_and(|editing| editing.cell.is_some());
                if !is_cell || !self.press_cell(document, fonts, id, pointer)? {
                    self.place_caret(document, fonts, pointer)?;
                }
                self.gesture = Some(Gesture::Text);
            }
            Hit::Element(id) if pointer.clicks == 2 && document.element(self.slide, id)?.holds_text() => {
                self.begin_text(document, fonts, id)?;
                self.gesture = Some(Gesture::Text);
            }
            Hit::Element(id) if pointer.clicks == 2 && document.element(self.slide, id)?.kind == Kind::Table && !document.element(self.slide, id)?.is_locked() => {
                self.press_cell(document, fonts, id, pointer)?;
                self.gesture = Some(Gesture::Text);
            }
            Hit::Element(id) => self.press_element(document, id, pointer)?,
            Hit::Slide | Hit::Outside => {
                let kept = if pointer.extend { self.selection.clone() } else { Vec::new() };
                self.select(kept.clone());
                let from = self.to_slide(pointer.x, pointer.y);
                self.gesture = Some(Gesture::Marquee { from, to: from, kept });
            }
            Hit::Resize(_) | Hit::Rotate => self.press_handle(document, &hit, pointer),
        }
        Ok(hit)
    }

    fn press_handle(&mut self, document: &Document, hit: &Hit, pointer: Pointer) {
        let Some(element) = self.single(document) else { return };
        let (id, frame) = (element.id.clone(), element.frame());
        self.gesture = Some(match hit {
            Hit::Resize(handle) => Gesture::Resize { from: (pointer.x, pointer.y), id, handle: *handle, frame },
            _ => Gesture::Rotate { id },
        });
    }

    fn press_element(&mut self, document: &Document, id: &ElementId, pointer: Pointer) -> Result<(), SlideError> {
        let slide = document.slide(self.slide)?;
        let members = slide.with_groups(std::slice::from_ref(id));
        let already = self.selection.contains(id);
        if pointer.extend {
            let mut ids = self.selection.clone();
            ids.retain(|id| !members.contains(id));
            if !already {
                ids.extend(members);
            }
            self.select(ids);
            return Ok(());
        }
        let kept = if already { self.selection.clone() } else { members };
        self.select(kept);
        let mut frames = self.frames(slide);
        frames.retain(|(id, _)| slide.element(id).is_ok_and(|element| !element.is_locked()));
        self.gesture = (!frames.is_empty()).then_some(Gesture::Move { from: (pointer.x, pointer.y), frames, moved: false });
        Ok(())
    }

    pub fn drag(&mut self, document: &mut Document, fonts: &mut Fonts, pointer: Pointer) -> Result<(), SlideError> {
        let Some(mut gesture) = self.gesture.take() else { return Ok(()) };
        let result = match &mut gesture {
            Gesture::Move { from, frames, moved } => {
                *moved |= !is_near(*from, (pointer.x, pointer.y), SLOP);
                if *moved { self.drag_frames(document, *from, frames, pointer) } else { Ok(()) }
            }
            Gesture::Resize { from, id, handle, frame } => self.drag_handle(document, *from, id, (*handle, *frame), pointer),
            Gesture::Rotate { id } => self.drag_rotation(document, id, pointer),
            Gesture::Marquee { from, to, kept } => {
                *to = self.to_slide(pointer.x, pointer.y);
                self.select_inside(document, *from, *to, kept)
            }
            Gesture::Text => self.drag_caret(document, fonts, pointer),
        };
        self.gesture = Some(gesture);
        result
    }

    fn moved_by(&self, from: (f32, f32), pointer: Pointer) -> (f64, f64) {
        let area = self.slide_rect();
        (f64::from((pointer.x - from.0) / area.width) * 100.0, f64::from((pointer.y - from.1) / area.height) * 100.0)
    }

    fn drag_frames(&mut self, document: &mut Document, from: (f32, f32), frames: &[(ElementId, Frame)], pointer: Pointer) -> Result<(), SlideError> {
        let Some(whole) = Frame::around(frames.iter().map(|(_, frame)| *frame)) else { return Ok(()) };
        let (across, down) = self.moved_by(from, pointer);
        let (mut x, mut y) = (whole.x + clamped_shift(whole.x, whole.width, across), whole.y + clamped_shift(whole.y, whole.height, down));
        let single = frames.len() == 1;
        self.guides = Guides { vertical: single && (x + whole.width / 2.0 - 50.0).abs() < SNAP, horizontal: single && (y + whole.height / 2.0 - 50.0).abs() < SNAP };
        if self.guides.vertical {
            x = 50.0 - whole.width / 2.0;
        }
        if self.guides.horizontal {
            y = 50.0 - whole.height / 2.0;
        }
        let slide = document.slide(self.slide)?;
        let mut shifts = Shifts::new();
        for (id, frame) in frames {
            let now = slide.element(id)?.frame();
            shifts.insert(id.clone(), (frame.x + x - whole.x - now.x, frame.y + y - whole.y - now.y));
        }
        document.shift(Grouping::Gesture, self.slide, &shifts)
    }

    fn drag_handle(&self, document: &mut Document, from: (f32, f32), id: &ElementId, (handle, frame): (Handle, Frame), pointer: Pointer) -> Result<(), SlideError> {
        let (across, down) = self.moved_by(from, pointer);
        let (right, bottom) = handle.place();
        let (x, width) = stretched(frame.x, frame.width, across, right);
        let (y, height) = stretched(frame.y, frame.height, down, bottom);
        document.set_frame(Grouping::Gesture, self.slide, id, Frame { x: tenth(x), y: tenth(y), width: tenth(width), height: tenth(height) })
    }

    fn drag_rotation(&self, document: &mut Document, id: &ElementId, pointer: Pointer) -> Result<(), SlideError> {
        let center = middle(self.area_of(document.element(self.slide, id)?));
        let radians = f64::from(pointer.y - center.1).atan2(f64::from(pointer.x - center.0));
        let mut degrees = (radians.to_degrees() + 90.0).round();
        if degrees < 0.0 {
            degrees += 360.0;
        }
        if pointer.extend {
            degrees = (degrees / TURN_STEP).round() * TURN_STEP;
        }
        document.edit(Grouping::Gesture, self.slide, std::slice::from_ref(id), |_, fields| fields.set_number("rotation", degrees))
    }

    fn select_inside(&mut self, document: &Document, from: (f64, f64), to: (f64, f64), kept: &[ElementId]) -> Result<(), SlideError> {
        let area = marquee_frame(from, to);
        if area.width <= SMALLEST_MARQUEE && area.height <= SMALLEST_MARQUEE {
            return Ok(());
        }
        let slide = document.slide(self.slide)?;
        let inside: Vec<ElementId> = slide.elements.iter().filter(|element| !element.is_hidden() && element.frame().touches(&area)).map(|element| element.id.clone()).collect();
        let mut ids = kept.to_vec();
        ids.extend(slide.with_groups(&inside).into_iter().filter(|id| !kept.contains(id)));
        self.selection = ids;
        Ok(())
    }

    pub fn release(&mut self, document: &mut Document) {
        self.gesture = None;
        self.guides = Guides::default();
        document.close_group();
    }

    pub fn guides(&self) -> Guides {
        self.guides
    }

    pub(crate) fn marquee(&self) -> Option<Rect> {
        let Some(Gesture::Marquee { from, to, .. }) = &self.gesture else { return None };
        let (area, frame) = (self.slide_rect(), marquee_frame(*from, *to));
        let part = |value: f64, whole: f32| value as f32 / 100.0 * whole;
        Some(Rect::new(area.x + part(frame.x, area.width), area.y + part(frame.y, area.height), part(frame.width, area.width), part(frame.height, area.height)))
    }
}

fn marquee_frame(from: (f64, f64), to: (f64, f64)) -> Frame {
    Frame { x: from.0.min(to.0), y: from.1.min(to.1), width: (from.0 - to.0).abs(), height: (from.1 - to.1).abs() }
}

impl Document {
    pub fn set_frame(&mut self, grouping: Grouping, slide: usize, id: &ElementId, frame: Frame) -> Result<(), SlideError> {
        self.edit(grouping, slide, std::slice::from_ref(id), |element, fields| {
            let old = element.frame();
            let sides = [("x", old.x, frame.x), ("y", old.y, frame.y), ("width", old.width, frame.width), ("height", old.height, frame.height)];
            sides.into_iter().filter(|(_, old, new)| old != new).try_for_each(|(key, _, new)| fields.set_number(key, new))
        })
    }
}
