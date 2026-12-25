use crate::app::App;
use crate::{Popup, PointerStep, SlideCursor};
use office_slide::{Handle, Hit, Pointer};
use std::time::{Duration, Instant};

const SINGLE: u32 = 1;
const DOUBLE: u32 = 2;
const TRIPLE: u32 = 3;
const TRIPLE_WITHIN: Duration = Duration::from_millis(400);

fn cursor_of(hit: &Hit) -> SlideCursor {
    match hit {
        Hit::Outside | Hit::Slide => SlideCursor::Arrow,
        Hit::Element(_) => SlideCursor::Move,
        Hit::Text(_) => SlideCursor::Text,
        Hit::Rotate => SlideCursor::Turn,
        Hit::Resize(Handle::TopLeft | Handle::BottomRight) => SlideCursor::Falling,
        Hit::Resize(Handle::TopRight | Handle::BottomLeft) => SlideCursor::Rising,
        Hit::Resize(Handle::Top | Handle::Bottom) => SlideCursor::Tall,
        Hit::Resize(Handle::Left | Handle::Right) => SlideCursor::Wide,
    }
}

impl App {
    pub(super) fn hover_slide(&self, x: f32, y: f32) {
        self.slides_screen.pointer.set((x, y));
        if self.is_drawing() {
            return self.slides().set_cursor(SlideCursor::Pen);
        }
        if let Some(hit) = self.with_deck(|deck| deck.view.hit(&deck.document, x, y)) {
            self.slides().set_cursor(cursor_of(&hit));
        }
    }

    pub(super) fn slide_pointer(&self, step: PointerStep, x: f32, y: f32, shift: bool) {
        self.slides_screen.pointer.set((x, y));
        if self.is_drawing() && step != PointerStep::Context {
            return self.draw_on_slide(step);
        }
        match step {
            PointerStep::Press => {
                let again = self.slides_screen.doubled.take().is_some_and(|moment| moment.elapsed() < TRIPLE_WITHIN);
                self.press_slide(if again { TRIPLE } else { SINGLE }, shift);
            }
            PointerStep::Double => {
                self.press_slide(DOUBLE, shift);
                self.release_slide();
                if self.edit_picked_drawing() {
                    return;
                }
                self.slides_screen.doubled.set(Some(Instant::now()));
            }
            PointerStep::Drag => self.drag_slide(),
            PointerStep::Release => self.release_slide(),
            PointerStep::Context => self.context_slide(),
        }
    }

    fn pointer_at(&self, clicks: u32, extend: bool) -> Pointer {
        let (x, y) = self.slides_screen.pointer.get();
        Pointer { x, y, extend, clicks }
    }

    fn press_slide(&self, clicks: u32, extend: bool) {
        let pointer = self.pointer_at(clicks, extend);
        self.slides_screen.extending.set(extend);
        self.slides_screen.pressed.set(self.with_deck(|deck| deck.document.revision()));
        self.look_at_deck(|deck, fonts| {
            let hit = deck.view.press(&mut deck.document, fonts, pointer)?;
            if clicks == TRIPLE && matches!(hit, Hit::Text(_)) {
                return deck.view.select_all_text(&deck.document, fonts);
            }
            Ok(())
        });
    }

    fn drag_slide(&self) {
        if self.slides_screen.pressed.get().is_none() {
            return;
        }
        let pointer = self.pointer_at(SINGLE, self.slides_screen.extending.get());
        self.report(self.with_type(|deck, fonts| deck.view.drag(&mut deck.document, fonts, pointer)));
        self.show_slide_place();
    }

    fn release_slide(&self) {
        let Some(before) = self.slides_screen.pressed.take() else { return };
        let now = self.with_deck(|deck| {
            deck.view.release(&mut deck.document);
            deck.document.revision()
        });
        self.apply_brush();
        self.apply_animation();
        if now == Some(before) { self.show_deck() } else { self.touched() }
    }

    fn context_slide(&self) {
        let (x, y) = self.slides_screen.pointer.get();
        let on_object = self.with_deck(|deck| match deck.view.hit(&deck.document, x, y) {
            Hit::Element(id) => {
                if !deck.view.selection().contains(&id) {
                    let members = deck.document.slide(deck.view.slide()).map_or_else(|_| vec![id.clone()], |slide| slide.with_groups(std::slice::from_ref(&id)));
                    deck.view.select(members);
                }
                true
            }
            Hit::Outside | Hit::Slide => {
                deck.view.select(Vec::new());
                false
            }
            _ => true,
        });
        self.show_deck();
        self.fill_popup(if on_object.unwrap_or_default() { Popup::OnObject } else { Popup::OnThumb });
    }
}
