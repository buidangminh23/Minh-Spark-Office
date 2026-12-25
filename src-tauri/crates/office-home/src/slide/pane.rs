use super::idea_tools::Ideas;
use crate::app::App;
use crate::{PaneRow, PaneTool, Popup};
use slint::VecModel;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Side {
    #[default]
    Nothing,
    Found,
    Comments,
    Effects,
    Access,
    Spelling,
    Ideas,
    Objects,
}

#[derive(Default)]
pub(super) struct Pane {
    pub side: Cell<Side>,
    pub picked: RefCell<String>,
    pub wanted: RefCell<(String, bool)>,
    pub rows: Rc<VecModel<PaneRow>>,
    pub tools: Rc<VecModel<PaneTool>>,
    pub ideas: RefCell<Option<Ideas>>,
}

pub(super) struct Shown {
    pub title: String,
    pub empty: String,
    pub tools: Vec<(&'static str, &'static str)>,
    pub rows: Vec<PaneRow>,
}

impl App {
    pub(super) fn open_pane(&self, side: Side) {
        self.slides_screen.pane.side.set(side);
        self.slides_screen.pane.ideas.take();
        self.slides_screen.pane.picked.take();
        self.slides().set_pane_shown(side != Side::Nothing);
        if side != Side::Nothing {
            self.slides().set_comparing(false);
            self.slides().set_paging(false);
        }
        self.show_deck();
    }

    pub(super) fn toggle_pane(&self, side: Side) {
        let is_seen = self.slides_screen.pane.side.get() == side && !self.slides().get_comparing() && !self.slides().get_paging();
        self.open_pane(if is_seen { Side::Nothing } else { side });
    }

    pub(super) fn show_pane(&self) {
        let pane = &self.slides_screen.pane;
        let shown = match pane.side.get() {
            Side::Nothing => return,
            Side::Found => self.found_pane(),
            Side::Comments => self.comment_pane(),
            Side::Effects => self.effect_pane(),
            Side::Access => self.access_pane(),
            Side::Spelling => self.spelling_pane(),
            Side::Ideas => self.idea_pane(),
            Side::Objects => self.object_pane(),
        };
        let slides = self.slides();
        slides.set_pane_title(shown.title.into());
        slides.set_pane_empty(shown.empty.into());
        crate::desk::sync(&pane.tools, shown.tools.iter().map(|(label, value)| PaneTool { label: self.text.t(label).into(), value: (*value).into() }).collect());
        crate::desk::sync(&pane.rows, shown.rows);
    }

    pub(super) fn pane_tool(&self, value: &str) {
        if value == "close" {
            return self.open_pane(Side::Nothing);
        }
        self.act(crate::Act::SlideTool, value);
    }

    pub(super) fn pane_pick(&self, value: &str, (x, y): (f32, f32)) {
        self.slides_screen.pane.picked.replace(value.to_owned());
        match self.slides_screen.pane.side.get() {
            Side::Nothing => return,
            Side::Found => return self.pick_slide(value.parse().unwrap_or_default()),
            Side::Ideas => return self.use_idea(value),
            Side::Access => return self.go_to_object(value),
            Side::Spelling => return self.go_to_object(value.rsplit_once(':').map_or(value, |(place, _)| place)),
            Side::Objects => {
                self.select_object(value);
                self.show_popup(Popup::SlideObjects, x, y);
            }
            Side::Comments => self.show_popup(Popup::SlideComments, x, y),
            Side::Effects => {
                self.select_effect(value);
                self.show_popup(Popup::SlideAnimations, x, y);
            }
        }
        self.show_pane();
    }
}
