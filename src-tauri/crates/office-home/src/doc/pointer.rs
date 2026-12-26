use super::Dragging;
use crate::app::App;
use crate::{DocCursor, PointerStep, Popup};
use office_doc::{Grain, Hit, MarginOf, Selection};
use slint::TimerMode;
use std::time::{Duration, Instant};

const SINGLE: u32 = 1;
const DOUBLE: u32 = 2;
const TRIPLE: u32 = 3;
const TRIPLE_WITHIN: Duration = Duration::from_millis(400);
const SCROLL_EVERY: Duration = Duration::from_millis(40);
pub(crate) const NOT_A_LINK: &str = "Liên kết này không phải địa chỉ web hoặc thư điện tử nên không mở được.";
const LINK_STARTS: [&str; 4] = ["http://", "https://", "mailto:", "tel:"];

pub(crate) fn is_link(address: &str) -> bool {
    let address = address.to_lowercase();
    LINK_STARTS.iter().any(|start| address.starts_with(start))
}

impl App {
    pub(super) fn place_in_doc(&self) -> (f32, f32) {
        let (x, y) = self.doc_screen.pointer.get();
        let zoom = self.with_writing(|writing| writing.view.zoom()).unwrap_or(1.0);
        (x / zoom, y / zoom)
    }

    pub(super) fn hover_doc(&self, x: f32, y: f32, control: bool) {
        self.doc_screen.pointer.set((x, y));
        if self.doc_screen.inking.is_on() {
            return self.docs().set_cursor(DocCursor::Pen);
        }
        let (x, y) = self.place_in_doc();
        let cursor = self.with_page(|writing, fonts| {
            if writing.view.grip_at(&writing.document, (x, y)).is_some() {
                return DocCursor::Wide;
            }
            let leads = control && writing.view.link_at(&writing.document, fonts, x, y).is_some();
            if leads || writing.view.target_at(&writing.document, fonts, (x, y)).is_some() {
                return DocCursor::Hand;
            }
            match writing.view.hit(&writing.document, fonts, x, y) {
                Hit::Text(_) => DocCursor::Text,
                Hit::Check(_) => DocCursor::Hand,
                Hit::Outside => DocCursor::Arrow,
            }
        });
        self.docs().set_cursor(cursor.unwrap_or(DocCursor::Arrow));
    }

    pub(super) fn doc_pointer(&self, step: PointerStep, at: (f32, f32), shift: bool, control: bool) {
        self.doc_screen.pointer.set(at);
        if self.ink_pointer(step) || self.docs().get_reading() && (step == PointerStep::Context || self.on_checkbox()) {
            return;
        }
        match step {
            PointerStep::Press if control && self.open_link_here() => {}
            PointerStep::Press if !shift && self.follow_list_here() => {}
            PointerStep::Press if !shift && self.grab_grip() => {}
            PointerStep::Press => {
                let again = self.doc_screen.doubled.take().is_some_and(|moment| moment.elapsed() < TRIPLE_WITHIN);
                self.press_doc(if again { TRIPLE } else { SINGLE }, shift);
                if !shift && self.grab_picture() {
                    self.doc_screen.dragging.take();
                }
            }
            PointerStep::Double if !self.docs().get_reading() && (self.open_margin_here() || self.open_atom_here() || self.open_picture_here()) => {}
            PointerStep::Double => {
                self.press_doc(DOUBLE, false);
                self.release_doc();
                self.doc_screen.doubled.set(Some(Instant::now()));
            }
            PointerStep::Drag => self.drag_doc(),
            PointerStep::Release => self.release_doc(),
            PointerStep::Context => self.context_doc(),
        }
    }

    fn on_checkbox(&self) -> bool {
        let (x, y) = self.place_in_doc();
        self.with_page(|writing, fonts| matches!(writing.view.hit(&writing.document, fonts, x, y), Hit::Check(_))).unwrap_or_default()
    }

    fn open_margin_here(&self) -> bool {
        let (x, y) = self.place_in_doc();
        let Some(margin) = self.with_writing(|writing| writing.view.margin_at(x, y)).flatten() else { return false };
        self.ask_page_form(match margin {
            MarginOf::First => "header-first",
            MarginOf::Even => "header-even",
            MarginOf::Every => "header",
        });
        true
    }

    fn open_atom_here(&self) -> bool {
        let at = self.place_in_doc();
        let Some(place) = self.with_page(|writing, fonts| writing.view.atom_at(&writing.document, fonts, at)).flatten() else { return false };
        self.edit_atom(&place)
    }

    fn open_picture_here(&self) -> bool {
        let at = self.place_in_doc();
        let on_text = self.with_page(|writing, fonts| matches!(writing.view.press(&mut writing.document, fonts, at, SINGLE, false), Hit::Text(_)));
        on_text == Some(true) && self.edit_doc_drawing()
    }

    fn follow_list_here(&self) -> bool {
        let at = self.place_in_doc();
        let Some(target) = self.with_page(|writing, fonts| writing.view.target_at(&writing.document, fonts, at)).flatten() else { return false };
        self.go_to_place(target);
        true
    }

    fn open_link_here(&self) -> bool {
        let (x, y) = self.place_in_doc();
        let Some(address) = self.with_page(|writing, fonts| writing.view.link_at(&writing.document, fonts, x, y)).flatten() else { return false };
        if is_link(&address) {
            self.docs().invoke_open_link(address.into());
        } else {
            self.fail(NOT_A_LINK);
        }
        true
    }

    fn press_doc(&self, clicks: u32, extend: bool) {
        let at = self.place_in_doc();
        let dragging = self.with_page(|writing, fonts| {
            let before = writing.document.revision();
            let hit = writing.view.press(&mut writing.document, fonts, at, clicks, extend);
            let picked = writing.document.selection().clone();
            let origin = if extend { Selection::caret(picked.anchor) } else { picked };
            (matches!(hit, Hit::Text(_)).then_some(Dragging { origin, grain: Grain::of_clicks(clicks) }), before != writing.document.revision())
        });
        let Some((dragging, changed)) = dragging else { return };
        self.doc_screen.dragging.replace(dragging);
        if changed { self.touched() } else { self.show_writing() }
    }

    fn drag_doc(&self) {
        if self.pull_picture() || self.doc_screen.dragging.borrow().is_none() {
            return;
        }
        self.reach_in_doc();
        let (_, y) = self.doc_screen.pointer.get();
        let outside = !(0.0..=self.doc_screen.size.get().1).contains(&y);
        if !outside {
            self.doc_screen.scrolling.stop();
        } else if !self.doc_screen.scrolling.running() {
            self.doc_screen.scrolling.start(TimerMode::Repeated, SCROLL_EVERY, || Self::with_current(Self::scroll_drag));
        }
    }

    fn scroll_drag(&self) {
        let (_, y) = self.doc_screen.pointer.get();
        let height = self.doc_screen.size.get().1;
        let past = if y < 0.0 { y } else { (y - height).max(0.0) };
        self.with_writing(|writing| writing.view.scroll_by(0.0, f64::from(past)));
        self.reach_in_doc();
    }

    fn reach_in_doc(&self) {
        let at = self.place_in_doc();
        self.with_page(|writing, fonts| {
            if let Some(dragging) = &*self.doc_screen.dragging.borrow() {
                writing.view.drag(&mut writing.document, fonts, at, &dragging.origin, dragging.grain);
            }
        });
        self.show_doc_place();
    }

    fn release_doc(&self) {
        if self.drop_picture() {
            return;
        }
        self.doc_screen.scrolling.stop();
        if self.doc_screen.dragging.take().is_none() {
            return;
        }
        if self.is_brushing() {
            self.use_brush();
        }
        self.show_writing();
    }

    fn context_doc(&self) {
        let at = self.place_in_doc();
        let in_table = self.with_page(|writing, fonts| {
            let picked = writing.document.selection().clone();
            let (start, end) = picked.ordered();
            let inside = matches!(writing.view.hit(&writing.document, fonts, at.0, at.1), Hit::Text(place) if place >= *start && place <= *end);
            if picked.is_empty() || !inside {
                writing.view.press(&mut writing.document, fonts, at, SINGLE, false);
            }
            writing.document.format().is_some_and(|format| format.in_table)
        });
        self.show_writing();
        self.fill_popup(if in_table.unwrap_or_default() { Popup::OnTable } else { Popup::OnText });
    }
}

#[cfg(test)]
mod tests {
    use super::is_link;

    #[test]
    fn only_web_and_mail_links_open() {
        assert!(is_link("HTTPS://example.com") && is_link("mailto:a@example.com"));
        assert!(!is_link("file:///C:/Windows") && !is_link("javascript:alert(1)") && !is_link("#muc-1"));
    }
}
