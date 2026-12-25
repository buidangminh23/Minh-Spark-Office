mod ask;
mod clipboard;
mod deck_export;
mod deck_paper;
mod doc_export;
mod moves;
mod packages;
mod export;
mod files;
mod history;
mod import;
mod kinds;
mod listbook;
pub(crate) mod lists;
pub(crate) mod menus;
mod paper;
mod print;
pub(crate) mod qr;
mod recovery;
pub(crate) mod render;
mod ribbon;
mod save;
mod show;
mod web_show;

pub(crate) use ask::{choice_field, text_field, Deed, Form};
pub use import::opens_here;
pub(crate) use import::text_content;
pub(crate) use kinds::file_kind;
pub(crate) use paper::{Button, Facts, Paper};
pub use recovery::Recovery;
pub(crate) use qr::colored_qr;
pub(crate) use render::png_of;
pub(crate) use ribbon::{Group, Item};
pub(crate) use show::{sync, Canvas};

pub(crate) mod parts {
    pub(crate) use super::ribbon::{choice, compact, compact_opens, group, large, letters, opens, small, tints, web};
}

use crate::app::App;
use crate::sheet::Book;
use crate::{Act, Dialog, DocumentTab, Editor, FormField, PopupRow, Swatch};
use ask::Pending;
use clipboard::Board;
use office_core::{now_ms, Core, FileKind, FileMeta, MetaPatch, Scope};
use office_paint::Fonts;
use save::{Goal, Then};
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer, SharedString, Timer, VecModel};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

pub(crate) const EDIT_FAILED: &str = "Chưa thực hiện được thao tác này trên tài liệu.";
const OPEN_FAILED: &str = "Không tìm thấy nội dung của tài liệu này.";
const OPEN_PREFIX: &str = "open:";

pub(crate) const fn header(label: &'static str, icon: &'static str) -> Button {
    paper::button(label, icon)
}

pub(crate) struct Tab {
    pub meta: FileMeta,
    pub scope: Scope,
    pub paper: Paper,
    ribbon: i32,
    context: Option<usize>,
    saving: bool,
    renamed: bool,
    unasked: bool,
    recovered: bool,
    after: Vec<Then>,
    running: Vec<Then>,
}

pub(crate) struct Desk {
    pub tabs: RefCell<Vec<Tab>>,
    pub current: RefCell<String>,
    pub fonts: RefCell<Option<Fonts>>,
    pub board: RefCell<Board>,
    pub rows: Rc<VecModel<PopupRow>>,
    pub swatches: Rc<VecModel<Swatch>>,
    pixels: RefCell<SharedPixelBuffer<Rgba8Pixel>>,
    pending: RefCell<Option<Pending>>,
    documents: Rc<VecModel<DocumentTab>>,
    fields: Rc<VecModel<FormField>>,
    icons: RefCell<HashMap<&'static str, Image>>,
    painting: Timer,
    storing: Timer,
    auto_save: Cell<bool>,
    auto_save_changed: RefCell<Box<dyn Fn(bool)>>,
    pub(crate) recovery: RefCell<Recovery>,
    copy_failed: Cell<bool>,
    leaving: Cell<bool>,
    given_up: RefCell<Vec<String>>,
    #[cfg(test)]
    pub handed: RefCell<Vec<(String, Vec<u8>)>>,
}

impl Default for Desk {
    fn default() -> Self {
        Self {
            tabs: RefCell::default(),
            current: RefCell::default(),
            fonts: RefCell::default(),
            board: RefCell::default(),
            rows: Rc::default(),
            swatches: Rc::default(),
            pixels: RefCell::new(SharedPixelBuffer::new(0, 0)),
            pending: RefCell::default(),
            documents: Rc::default(),
            fields: Rc::default(),
            icons: RefCell::default(),
            painting: Timer::default(),
            storing: Timer::default(),
            auto_save: Cell::default(),
            auto_save_changed: RefCell::new(Box::new(|_| {})),
            recovery: RefCell::default(),
            copy_failed: Cell::default(),
            leaving: Cell::default(),
            given_up: RefCell::default(),
            #[cfg(test)]
            handed: RefCell::default(),
        }
    }
}

enum Loaded {
    Native(Paper),
    Web,
    Missing,
}

fn load(core: &Core, scope: &Scope, id: &str, kind: FileKind) -> Loaded {
    match core.load_content(scope, id) {
        Ok(Some(bytes)) => match Paper::open(kind, &bytes) {
            Ok(Some(paper)) => Loaded::Native(paper),
            Ok(None) | Err(_) => Loaded::Web,
        },
        Ok(None) => Loaded::Missing,
        Err(_) => Loaded::Web,
    }
}

impl App {
    pub(crate) fn editor(&self) -> Editor<'_> {
        self.home.global::<Editor>()
    }

    pub(crate) fn with_tab_of<T>(&self, id: &str, work: impl FnOnce(&mut Tab) -> T) -> Option<T> {
        self.desk.tabs.borrow_mut().iter_mut().find(|tab| tab.meta.id == id).map(work)
    }

    pub(crate) fn with_tab<T>(&self, work: impl FnOnce(&mut Tab) -> T) -> Option<T> {
        self.with_tab_of(&self.desk.current.borrow(), work)
    }

    pub(crate) fn with_book<T>(&self, work: impl FnOnce(&mut Book) -> T) -> Option<T> {
        self.with_tab(|tab| if let Paper::Sheet(book) = &mut tab.paper { Some(work(book)) } else { None })?
    }

    pub(crate) fn kind(&self) -> Option<FileKind> {
        self.with_tab(|tab| tab.paper.facts().kind)
    }

    pub(crate) fn stem(&self) -> String {
        self.with_tab(|tab| tab.meta.name.rsplit_once('.').map_or(&*tab.meta.name, |(stem, _)| stem).to_owned()).unwrap_or_default()
    }

    pub(crate) fn touched(&self) {
        self.show_paper();
        self.store_soon();
    }

    pub(crate) fn takes(&self, requests: &[String]) -> bool {
        let [request] = requests else { return false };
        if let Some(facts) = paper::facts_for(request) {
            self.new_document(facts);
            return true;
        }
        let Some(id) = request.strip_prefix(OPEN_PREFIX) else { return false };
        let Some(file) = self.library.borrow().by_id(id).filter(|file| paper::facts_of(file.kind).is_some()).cloned() else { return false };
        self.open_document(file);
        true
    }

    fn new_document(&self, facts: &'static Facts) {
        let name = format!("{}{}", self.text.t(facts.name), facts.ending);
        match Paper::blank(facts.kind, &name) {
            Ok(paper) => self.add_document(name, paper),
            Err(error) => {
                eprintln!("desk: {error}");
                self.fail(EDIT_FAILED);
            }
        }
    }

    pub(crate) fn add_document(&self, name: String, paper: Paper) {
        let facts = paper.facts();
        let scope = self.scope.borrow().clone();
        let Ok(bytes) = paper.bytes() else { return self.fail(EDIT_FAILED) };
        let stored = import::first_meta(name, facts.kind, facts.preview, bytes.len());
        let written = stored.clone();
        let target = scope.clone();
        self.in_background(
            move |core| core.save_file(&target, written, Some(&bytes)),
            move |app, outcome| match outcome {
                Ok(_) => app.show_document(stored, scope, paper),
                Err(_) => app.fail(crate::messages::ACTION_FAILED),
            },
        );
    }

    fn open_document(&self, file: FileMeta) {
        if self.with_tab_of(&file.id, |_| ()).is_some() {
            return self.pick_document(&file.id);
        }
        self.shell().set_dialog(Dialog::Opening);
        let scope = self.scope.borrow().clone();
        let (id, kind) = (file.id.clone(), file.kind);
        let source = scope.clone();
        self.in_background(
            move |core| load(core, &source, &id, kind),
            move |app, loaded| {
                app.shell().set_dialog(Dialog::None);
                match loaded {
                    Loaded::Native(paper) => app.show_document(file, scope, paper),
                    Loaded::Web => app.hand_over(vec![format!("{OPEN_PREFIX}{}", file.id)]),
                    Loaded::Missing => app.fail(OPEN_FAILED),
                }
                app.open_waiting();
            },
        );
    }

    fn show_document(&self, meta: FileMeta, scope: Scope, paper: Paper) {
        let id = meta.id.clone();
        let ribbon = paper.facts().first_ribbon;
        self.desk.tabs.borrow_mut().push(Tab { meta, scope, paper, ribbon, context: None, saving: false, renamed: false, unasked: false, recovered: false, after: Vec::new(), running: Vec::new() });
        self.mark_opened(&id);
        self.pick_document(&id);
        self.offer_recovery(&id);
    }

    fn mark_opened(&self, id: &str) {
        let Some(scope) = self.with_tab_of(id, |tab| tab.scope.clone()) else { return };
        let id = id.to_owned();
        self.in_background(
            move |core| core.update_meta(&scope, &id, MetaPatch { opened_at: Some(now_ms()), ..MetaPatch::default() }),
            |app, outcome| {
                if outcome.is_err() {
                    eprintln!("desk: the time of opening was not recorded");
                }
                app.reload();
            },
        );
    }

    pub(crate) fn pick_document(&self, id: &str) {
        self.commit_entry();
        self.grid.brush.take();
        self.desk.current.replace(id.to_owned());
        self.rest_readers(Some(id));
        self.rest_decks();
        self.fit_paper();
        self.core.set_open_files(&self.open_ids());
        self.core.set_active_file(Some(id));
        let editor = self.editor();
        self.show_frame();
        editor.set_open(true);
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
        self.show_paper();
        if self.with_tab(|tab| std::mem::take(&mut tab.unasked)) == Some(true) {
            self.offer_kept_copy(id);
        }
    }

    fn open_ids(&self) -> Vec<String> {
        self.desk.tabs.borrow().iter().map(|tab| tab.meta.id.clone()).collect()
    }

    pub(crate) fn keep_documents(&self, auto_save: bool, changed: Box<dyn Fn(bool)>, recovery: Recovery) {
        self.desk.auto_save.set(auto_save);
        *self.desk.auto_save_changed.borrow_mut() = changed;
        self.desk.recovery.replace(recovery);
    }

    pub(crate) fn has_documents(&self) -> bool {
        !self.desk.tabs.borrow().is_empty()
    }

    fn show_home(&self) {
        self.commit_entry();
        self.rest_readers(None);
        self.rest_decks();
        self.editor().set_open(false);
        self.home.set_view(0);
        self.show_documents();
        self.render();
    }

    fn drop_document(&self, id: &str) {
        self.desk.tabs.borrow_mut().retain(|tab| tab.meta.id != id);
        let left = self.open_ids();
        self.core.set_open_files(&left);
        self.leave_doc(id);
        let was_current = *self.desk.current.borrow() == id;
        if was_current {
            self.grid.typing.take();
        }
        match left.last() {
            Some(next) if self.editor().get_open() && was_current => self.pick_document(next),
            Some(next) => {
                if was_current {
                    self.desk.current.replace(next.clone());
                    self.core.set_active_file(None);
                }
                self.show_documents();
            }
            None => self.rest(),
        }
    }

    fn rest(&self) {
        self.core.set_active_file(None);
        self.desk.current.take();
        self.desk.fonts.take();
        self.desk.pixels.replace(SharedPixelBuffer::new(0, 0));
        self.grid.clip.take();
        self.clear_pictures();
        self.show_home();
    }

    pub(crate) fn act(&self, act: Act, value: &str) {
        if self.is_working() {
            return;
        }
        if self.common_act(act, value) {
            return;
        }
        let done = match self.kind() {
            Some(FileKind::Sheet) => self.act_on_sheet(act, value),
            Some(FileKind::Pdf) => self.act_on_pdf(act, value),
            Some(FileKind::Slide) => self.act_on_slides(act, value),
            Some(FileKind::Doc) => self.act_on_doc(act, value),
            _ => false,
        };
        debug_assert!(done || matches!(act, Act::None | Act::Find), "no handler for {act:?}");
    }

    fn common_act(&self, act: Act, value: &str) -> bool {
        if !matches!(act, Act::Full | Act::Blank | Act::Home | Act::PickTab | Act::Close | Act::Save | Act::AutoSave | Act::FullScreen | Act::History) {
            return false;
        }
        self.commit_entry();
        match act {
            Act::Full => self.offer_web(value),
            Act::Blank if !value.is_empty() => self.new_doc_from(value),
            Act::Blank => {
                if let Some(facts) = self.with_tab(|tab| tab.paper.facts()) {
                    self.request(vec![facts.request.to_owned()]);
                }
            }
            Act::Home => self.show_home(),
            Act::PickTab => self.pick_document(value),
            Act::Close => {
                let id = if value.is_empty() { self.desk.current.borrow().clone() } else { value.to_owned() };
                self.reach(Goal::Drop(id));
            }
            Act::Save => self.save_now(),
            Act::History => self.show_history(),
            Act::AutoSave => self.toggle_auto_save(),
            _ => self.home.window().set_fullscreen(!self.home.window().is_fullscreen()),
        }
        true
    }
}

pub(crate) fn wire<A: 'static>(app: &Rc<App>, action: impl Fn(&App, A) + 'static) -> impl Fn(A) + 'static {
    let weak = Rc::downgrade(app);
    move |given| {
        if let Some(app) = weak.upgrade() {
            action(&app, given);
        }
    }
}

pub(crate) fn connect(app: &Rc<App>) {
    app.attach_models();
    let editor = app.editor();
    let run = wire(app, |app, (act, value): (Act, SharedString)| app.act(act, &value));
    editor.on_act(move |act, value| run((act, value)));
    let run = wire(app, |app, (popup, x, y)| app.show_popup(popup, x, y));
    editor.on_show_popup(move |popup, x, y| run((popup, x, y)));
    editor.on_show_ribbon(wire(app, App::show_ribbon));
    let run = wire(app, |app, ()| app.commit_title());
    editor.on_commit_title(move || run(()));
    editor.on_answer(wire(app, App::answer));
    let run = wire(app, |app, ()| app.cancel_ask());
    editor.on_cancel_ask(move || run(()));
    crate::sheet::connect(app);
    crate::pdf::connect(app);
    crate::slide::connect(app);
    crate::doc::connect(app);
}
