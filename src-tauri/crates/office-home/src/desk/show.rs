use super::Tab;
use crate::app::App;
use crate::{DocumentTab, HeaderButton, SaveState};
use office_core::FileKind;
use slint::{ComponentHandle, Image, Model, ModelRc, SharedPixelBuffer, SharedString, TimerMode, VecModel};
use std::time::Duration;

const LARGEST_SIDE: u32 = 16_384;

pub(crate) struct Canvas<'a> {
    pub pixels: &'a mut [u8],
    pub width: u32,
    pub height: u32,
    pub scale: f32,
}

pub(crate) fn sync<T: Clone + PartialEq + 'static>(model: &VecModel<T>, rows: Vec<T>) {
    if model.row_count() == rows.len() {
        for (index, row) in rows.into_iter().enumerate() {
            if model.row_data(index).as_ref() != Some(&row) {
                model.set_row_data(index, row);
            }
        }
    } else {
        model.set_vec(rows);
    }
}

impl App {
    pub(super) fn show_documents(&self) {
        let current = self.desk.current.borrow().clone();
        let shown = |tab: &Tab| DocumentTab { id: tab.meta.id.as_str().into(), name: tab.meta.name.as_str().into(), active: tab.meta.id == current, kind: tab.paper.facts().shown };
        sync(&self.desk.documents, self.desk.tabs.borrow().iter().map(shown).collect());
    }

    pub(super) fn show_frame(&self) {
        let Some((facts, ribbon, context)) = self.with_tab(|tab| (tab.paper.facts(), tab.ribbon, tab.context)) else { return };
        let editor = self.editor();
        if editor.get_kind() != facts.shown {
            self.clear_pictures();
        }
        editor.set_kind(facts.shown);
        let button = |button: &super::Button| {
            let label: SharedString = self.text.t(button.label).into();
            HeaderButton { icon: self.icon(button.icon), act: button.act, value: label.clone(), label, filled: button.filled }
        };
        editor.set_buttons(ModelRc::new(VecModel::from(facts.buttons.iter().map(button).collect::<Vec<_>>())));
        editor.set_ribbons(ModelRc::new(VecModel::from(facts.ribbons.iter().copied().chain(context.map(|index| facts.contexts[index].0)).map(SharedString::from).collect::<Vec<_>>())));
        self.show_ribbon(ribbon);
    }

    pub(crate) fn show_paper(&self) {
        self.show_documents();
        let Some((title, kind, (undo, redo))) = self.with_tab(|tab| (tab.meta.name.clone(), tab.paper.facts().kind, tab.paper.steps())) else { return };
        let editor = self.editor();
        editor.set_title(title.into());
        editor.set_can_undo(undo);
        editor.set_can_redo(redo);
        match kind {
            FileKind::Pdf => self.show_reader(),
            FileKind::Slide => self.show_deck(),
            FileKind::Doc => self.show_writing(),
            _ => self.show_book(),
        }
        self.show_state();
    }

    pub(crate) fn show_state(&self) {
        let state = self.with_tab(|tab| if tab.saving { SaveState::Saving } else if tab.paper.is_changed() { SaveState::Unsaved } else { SaveState::Saved });
        self.editor().set_state(state.unwrap_or(SaveState::Saved));
        self.editor().set_auto_save(self.desk.auto_save.get());
    }

    pub(super) fn attach_models(&self) {
        let editor = self.editor();
        editor.set_documents(ModelRc::from(self.desk.documents.clone()));
        editor.set_rows(ModelRc::from(self.desk.rows.clone()));
        editor.set_swatches(ModelRc::from(self.desk.swatches.clone()));
        editor.set_fields(ModelRc::from(self.desk.fields.clone()));
    }

    pub(super) fn clear_pictures(&self) {
        self.sheets().set_picture(Image::default());
        self.pages().set_picture(Image::default());
        self.slides().set_picture(Image::default());
        self.docs().set_picture(Image::default());
    }

    pub(super) fn fit_paper(&self) {
        match self.kind() {
            Some(FileKind::Pdf) => self.fit_reader(),
            Some(FileKind::Slide) => self.fit_deck(),
            Some(FileKind::Doc) => self.fit_writing(),
            _ => self.fit_book(),
        }
    }

    pub(crate) fn paint_soon(&self) {
        if !self.desk.painting.running() {
            self.desk.painting.start(TimerMode::SingleShot, Duration::ZERO, || Self::with_current(Self::paint));
        }
    }

    pub(crate) fn paint(&self) {
        match self.kind() {
            Some(FileKind::Sheet) => self.paint_grid(),
            Some(FileKind::Pdf) => self.paint_pages(),
            Some(FileKind::Slide) => self.paint_slides(),
            Some(FileKind::Doc) => self.paint_writing(),
            _ => {}
        }
    }

    pub(crate) fn paint_onto(&self, size: (f32, f32), show: impl Fn(Image), draw: impl FnOnce(Canvas)) {
        self.paint_scaled(size, self.home.window().scale_factor(), show, draw);
    }

    pub(crate) fn paint_scaled(&self, size: (f32, f32), scale: f32, show: impl Fn(Image), draw: impl FnOnce(Canvas)) {
        let (width, height) = ((size.0 * scale).round() as u32, (size.1 * scale).round() as u32);
        if !(1..=LARGEST_SIDE).contains(&width) || !(1..=LARGEST_SIDE).contains(&height) {
            return;
        }
        show(Image::default());
        let mut pixels = self.desk.pixels.borrow_mut();
        if (pixels.width(), pixels.height()) != (width, height) {
            *pixels = SharedPixelBuffer::new(width, height);
        }
        draw(Canvas { pixels: pixels.make_mut_bytes(), width, height, scale });
        show(Image::from_rgba8(pixels.clone()));
    }
}
