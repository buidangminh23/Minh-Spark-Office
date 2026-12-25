use crate::app::App;
use crate::SlideStep;
use office_paint::{Color, Rect, Surface};
use office_slide::{paint_slide, Painter};
use slint::ComponentHandle;

pub(super) struct Show {
    order: Vec<usize>,
    at: usize,
    was_full: bool,
}

impl App {
    pub(super) fn present(&self, from: usize) -> bool {
        self.end_text();
        let Some((order, effects)) = self.with_deck(|deck| {
            let shown: Vec<_> = (0..deck.document.slide_count()).filter(|index| !deck.document.is_slide_hidden(*index)).collect();
            (shown, deck.document.plays_effects())
        }) else {
            return false;
        };
        if effects {
            self.offer_web(&self.text.t("Trình chiếu có hiệu ứng"));
            return true;
        }
        let at = order.iter().position(|index| *index >= from).unwrap_or(order.len().saturating_sub(1));
        self.start_show(order, at);
        true
    }

    pub(super) fn start_show(&self, order: Vec<usize>, at: usize) {
        self.end_text();
        if order.is_empty() {
            return self.tell("Mọi trang chiếu đang ẩn. Hiện ít nhất một trang để trình chiếu.");
        }
        let window = self.home.window();
        let was_full = window.is_fullscreen();
        self.slides_screen.show.replace(Some(Show { order, at, was_full }));
        window.set_fullscreen(true);
        self.slides().set_ended(false);
        self.slides().set_showing(true);
        self.paint_soon();
    }

    pub(super) fn step_show(&self, step: SlideStep) {
        let mut show = self.slides_screen.show.borrow_mut();
        let Some(running) = show.as_mut() else { return };
        let end = running.order.len();
        match step {
            SlideStep::Next => running.at += 1,
            SlideStep::Back => running.at = running.at.saturating_sub(1),
            SlideStep::First => running.at = 0,
            SlideStep::Last => running.at = end - 1,
            SlideStep::Leave => running.at = end + 1,
        }
        let (at, was_full) = (running.at, running.was_full);
        let last = running.order[at.min(end - 1)];
        if at > end {
            show.take();
        }
        drop(show);
        self.slides().set_ended(at == end);
        if at > end {
            self.leave_show(last, was_full);
        } else {
            self.paint_soon();
        }
    }

    fn leave_show(&self, last: usize, was_full: bool) {
        self.slides().set_showing(false);
        self.home.window().set_fullscreen(was_full);
        let editor = self.editor();
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
        self.pick_slide(last);
    }

    pub(crate) fn is_showing(&self) -> bool {
        self.slides_screen.show.borrow().is_some()
    }

    pub(super) fn paint_show(&self) {
        let Some(index) = self.slides_screen.show.borrow().as_ref().and_then(|show| show.order.get(show.at).copied()) else { return };
        let window = self.home.window();
        let size = window.size().to_logical(window.scale_factor());
        let show = |picture| self.slides().set_picture(picture);
        self.paint_onto((size.width, size.height), show, |canvas| {
            let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, canvas.scale);
            surface.fill(Rect::new(0.0, 0.0, size.width, size.height), Color::BLACK);
            let mut pictures = self.slides_screen.pictures.borrow_mut();
            let outcome = self.with_type(|deck, fonts| {
                let mut painter = Painter { document: &deck.document, fonts, pictures: &mut pictures, surface: &mut surface };
                paint_slide(&mut painter, index, Rect::new(0.0, 0.0, size.width, size.height))
            });
            if let Some(Err(error)) = outcome {
                eprintln!("slide: {error}");
            }
        });
    }
}
