mod act;
mod brand_tools;
mod clip;
mod comment_tools;
mod compare_tools;
mod deck_tools;
mod design_tools;
mod draw_tools;
mod effect_tools;
mod forms;
mod format;
mod idea_tools;
mod insert_tools;
mod keys;
mod list_tools;
mod menus;
mod object_tools;
mod pane;
mod pen_tools;
mod picture_tools;
mod pointer;
mod preview;
mod present;
mod review_tools;
mod ribbon;
mod setup_tools;
mod sheet_data;
mod show;
mod show_extras;
mod show_lens;
mod show_marks;
mod show_tools;
mod sounds;
mod table_tools;
mod text_tools;
mod thumbs;
mod timing_tools;
mod tools;
mod view_tools;

pub(crate) use act::{connect, image_type};
pub(crate) use ribbon::{CONTEXTS, RIBBON};

use crate::app::App;
use crate::desk::{header, Button, Facts, Paper, EDIT_FAILED};
use crate::{Act, Kind, SlideOutline, SlideThumb, Slides};
use clip::Copied;
use office_core::FileKind;
use office_paint::Fonts;
use office_slide::{AnimationBrush, Aspect, Brush, Document, Element, ElementId, Opened, Pictures, Slide, SlideError, View};
use pane::Pane;
use pen_tools::Pen;
use present::Show;
use preview::Playing;
use slint::{ComponentHandle, Image, Timer, VecModel};
use sounds::Speaker;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::time::Instant;

const FIRST_THEME: &str = "office-classic";

pub(crate) static FACTS: Facts = Facts {
    kind: FileKind::Slide,
    shown: Kind::Slide,
    request: "new:slide",
    name: "Bài thuyết trình mới",
    ending: ".pptx",
    preview: "23 Slides — Bài thuyết trình phong cách Microsoft PowerPoint",
    saved: "Đã lưu bài thuyết trình",
    buttons: &[
        Button { act: Act::History, ..header("Lịch sử", "history") },
        Button { act: Act::Save, ..header("Lưu", "save") },
        Button { act: Act::ExportOffice, ..header("Xuất .pptx", "download") },
        Button { act: Act::Print, ..header("In", "printer") },
        Button { act: Act::Present, filled: true, ..header("Trình chiếu (F5)", "play") },
    ],
    ribbons: &["Tệp", "Trang đầu", "Chèn", "Vẽ", "Thiết kế", "Chuyển tiếp", "Hoạt hình", "Trình chiếu", "Ghi", "Xem lại", "Xem"],
    contexts: CONTEXTS,
    first_ribbon: 1,
};

pub(crate) struct Deck {
    pub document: Document,
    pub view: View,
}

fn told(error: SlideError) -> String {
    error.to_string()
}

impl Deck {
    fn new(document: Document) -> Self {
        let view = View::new(&document);
        Self { document, view }
    }

    pub fn blank() -> Result<Self, String> {
        Document::new(Aspect::Wide, FIRST_THEME).map(Self::new).map_err(told)
    }

    pub fn open(bytes: &[u8]) -> Result<Option<Self>, String> {
        match Document::open(bytes).map_err(told)? {
            Opened::Ready(document) => Ok(Some(Self::new(*document))),
            Opened::NeedsFullEditor(_) => Ok(None),
        }
    }

    pub fn swap(&mut self, document: Document) {
        let (slide, tone) = (self.view.slide().min(document.slide_count().saturating_sub(1)), self.view.tone());
        self.document = document;
        self.view = View::new(&self.document);
        self.view.set_tone(tone);
        self.view.show_slide(&mut self.document, slide);
    }

    fn picked(&self) -> Vec<Arc<Element>> {
        let slide = self.view.slide();
        self.view.selection().iter().filter_map(|id| self.document.element(slide, id).ok().cloned()).collect()
    }

    fn picked_ids(&self) -> Vec<ElementId> {
        self.view.selection().to_vec()
    }
}

#[derive(Default)]
pub(crate) struct Screen {
    size: Cell<(f32, f32)>,
    seen: Cell<(usize, usize)>,
    card: Cell<(f32, f32)>,
    pointer: Cell<(f32, f32)>,
    extending: Cell<bool>,
    pressed: Cell<Option<u64>>,
    doubled: Cell<Option<Instant>>,
    painted: RefCell<Vec<(Arc<Slide>, Image)>>,
    thumbs: Rc<VecModel<SlideThumb>>,
    outline: Rc<VecModel<SlideOutline>>,
    pictures: RefCell<Pictures>,
    painting: Timer,
    copied: RefCell<Option<Copied>>,
    brush: RefCell<Option<Brush>>,
    motion: RefCell<Option<AnimationBrush>>,
    show: RefCell<Option<Show>>,
    stage: Cell<(f32, f32)>,
    playing: Timer,
    preview: RefCell<Option<Playing>>,
    pen: Pen,
    grid: Cell<bool>,
    ruler: Cell<bool>,
    pane: Pane,
    compared: Cell<(f32, f32)>,
    speaker: Speaker,
    lens_at: Cell<(f32, f32)>,
}

impl App {
    pub(crate) fn slides(&self) -> Slides<'_> {
        self.home.global::<Slides>()
    }

    pub(crate) fn with_deck<T>(&self, work: impl FnOnce(&mut Deck) -> T) -> Option<T> {
        self.with_tab(|tab| if let Paper::Slide(deck) = &mut tab.paper { Some(work(deck)) } else { None })?
    }

    fn with_type<T>(&self, work: impl FnOnce(&mut Deck, &mut Fonts) -> T) -> Option<T> {
        let mut fonts = self.desk.fonts.borrow_mut();
        let fonts = fonts.get_or_insert_with(Fonts::new);
        self.with_deck(|deck| work(deck, fonts))
    }

    fn change_deck(&self, work: impl FnOnce(&mut Deck, &mut Fonts) -> Result<(), SlideError>) {
        self.report(self.with_type(work));
        self.touched();
    }

    fn look_at_deck(&self, work: impl FnOnce(&mut Deck, &mut Fonts) -> Result<(), SlideError>) {
        self.report(self.with_type(work));
        self.show_deck();
    }

    fn report(&self, outcome: Option<Result<(), SlideError>>) {
        if let Some(Err(error)) = outcome {
            eprintln!("slide: {error}");
            self.fail(EDIT_FAILED);
        }
    }

    pub(crate) fn rest_decks(&self) {
        self.slides_screen.thumbs.set_vec(Vec::new());
        self.slides_screen.outline.set_vec(Vec::new());
        self.slides_screen.pictures.borrow_mut().clear();
        self.slides_screen.painted.borrow_mut().clear();
        self.slides_screen.pane.ideas.take();
        for tab in self.desk.tabs.borrow_mut().iter_mut() {
            if let Paper::Slide(deck) = &mut tab.paper {
                deck.view.rest();
            }
        }
    }
}

#[cfg(test)]
mod extras_tests;
#[cfg(test)]
mod list_tests;
#[cfg(test)]
mod object_tests;
#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod show_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tool_tests;
#[cfg(test)]
mod view_tests;
