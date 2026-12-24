mod act;
mod ask;
mod cells;
mod clipboard;
mod entry;
mod find;
mod grid;
mod keys;
mod menus;
mod pointer;
mod recovery;
mod ribbon;
mod save;
mod show;
mod style;

pub use recovery::Recovery;

use crate::app::App;
use crate::{Dialog, PopupRow, SheetTab, Sheets, Swatch};
use ask::Pending;
use clipboard::Board;
use entry::Typing;
use office_core::{now_ms, Core, FileKind, FileMeta, MetaPatch, Scope};
use office_paint::Fonts;
use office_sheet::{Clip, Document, Opened, Picked, SheetError, SheetId, View};
use pointer::Drag;
use save::Then;
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer, Timer, VecModel};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

const EDIT_FAILED: &str = "Chưa thực hiện được thao tác này trên bảng tính.";
const OPEN_FAILED: &str = "Không tìm thấy nội dung của bảng tính này.";
const NEW_NAME: &str = "Bảng tính mới";
const NEW_REQUEST: &str = "new:sheet";
const OPEN_PREFIX: &str = "open:";

pub(crate) struct Book {
    pub meta: FileMeta,
    pub scope: Scope,
    pub document: Document,
    pub view: View,
    pub saving: bool,
    recovered: bool,
    after: Vec<Then>,
    running: Vec<Then>,
}

pub(crate) struct Desk {
    pub books: RefCell<Vec<Book>>,
    pub current: RefCell<String>,
    fonts: RefCell<Option<Fonts>>,
    pixels: RefCell<SharedPixelBuffer<Rgba8Pixel>>,
    size: Cell<(f32, f32)>,
    typing: RefCell<Option<Typing>>,
    drag: Cell<Drag>,
    pointer: Cell<(f32, f32)>,
    board: RefCell<Board>,
    clip: RefCell<Option<(String, Clip)>>,
    brush: RefCell<Option<Clip>>,
    pending: RefCell<Option<Pending>>,
    documents: Rc<VecModel<SheetTab>>,
    tabs: Rc<VecModel<SheetTab>>,
    rows: Rc<VecModel<PopupRow>>,
    swatches: Rc<VecModel<Swatch>>,
    icons: RefCell<HashMap<&'static str, Image>>,
    painting: Timer,
    counting: Timer,
    storing: Timer,
    gliding: Timer,
    auto_save: Cell<bool>,
    auto_save_changed: RefCell<Box<dyn Fn(bool)>>,
    recovery: RefCell<Recovery>,
    copy_failed: Cell<bool>,
    leaving: Cell<bool>,
    given_up: RefCell<Vec<String>>,
}

impl Default for Desk {
    fn default() -> Self {
        Self {
            books: RefCell::default(),
            current: RefCell::default(),
            fonts: RefCell::default(),
            pixels: RefCell::new(SharedPixelBuffer::new(0, 0)),
            size: Cell::default(),
            typing: RefCell::default(),
            drag: Cell::default(),
            pointer: Cell::default(),
            board: RefCell::default(),
            clip: RefCell::default(),
            brush: RefCell::default(),
            pending: RefCell::default(),
            documents: Rc::default(),
            tabs: Rc::default(),
            rows: Rc::default(),
            swatches: Rc::default(),
            icons: RefCell::default(),
            painting: Timer::default(),
            counting: Timer::default(),
            storing: Timer::default(),
            gliding: Timer::default(),
            auto_save: Cell::default(),
            auto_save_changed: RefCell::new(Box::new(|_| {})),
            recovery: RefCell::default(),
            copy_failed: Cell::default(),
            leaving: Cell::default(),
            given_up: RefCell::default(),
        }
    }
}

enum Loaded {
    Native(Box<Document>),
    Web,
    Missing,
}

fn load(core: &Core, scope: &Scope, id: &str) -> Loaded {
    match core.load_content(scope, id) {
        Ok(Some(bytes)) => match Document::open(&bytes) {
            Ok(Opened::Ready(document)) => Loaded::Native(document),
            Ok(Opened::NeedsFullEditor(_)) | Err(_) => Loaded::Web,
        },
        Ok(None) => Loaded::Missing,
        Err(_) => Loaded::Web,
    }
}

impl App {
    pub(crate) fn sheets(&self) -> Sheets<'_> {
        self.home.global::<Sheets>()
    }

    pub(crate) fn with_book<T>(&self, work: impl FnOnce(&mut Book) -> T) -> Option<T> {
        let current = self.desk.current.borrow();
        self.desk.books.borrow_mut().iter_mut().find(|book| book.meta.id == *current).map(work)
    }

    pub(crate) fn with_book_of<T>(&self, id: &str, work: impl FnOnce(&mut Book) -> T) -> Option<T> {
        self.desk.books.borrow_mut().iter_mut().find(|book| book.meta.id == id).map(work)
    }

    pub(crate) fn edit<T>(&self, work: impl FnOnce(&mut Document, &SheetId, Picked) -> Result<T, SheetError>) -> Option<T> {
        let outcome = self.with_book(|book| {
            let done = work(&mut book.document, &book.view.sheet, book.view.picked)?;
            book.view.refresh(&book.document)?;
            Ok(done)
        })?;
        self.settle(outcome)
    }

    pub(crate) fn settle<T>(&self, outcome: Result<T, SheetError>) -> Option<T> {
        match outcome {
            Ok(done) => {
                self.touched();
                Some(done)
            }
            Err(error) => {
                eprintln!("sheet: {error}");
                self.fail(EDIT_FAILED);
                None
            }
        }
    }

    pub(crate) fn touched(&self) {
        self.show_book();
        self.store_soon();
    }

    pub(crate) fn takes(&self, requests: &[String]) -> bool {
        let [request] = requests else { return false };
        if request == NEW_REQUEST {
            self.new_sheet();
            return true;
        }
        let Some(id) = request.strip_prefix(OPEN_PREFIX) else { return false };
        let Some(file) = self.library.borrow().by_id(id).filter(|file| file.kind == FileKind::Sheet).cloned() else { return false };
        self.open_sheet(file);
        true
    }

    fn new_sheet(&self) {
        let now = now_ms();
        let name = format!("{}.xlsx", self.text.t(NEW_NAME));
        let meta = FileMeta { id: String::new(), name, kind: FileKind::Sheet, created_at: now, updated_at: now, opened_at: now, starred: false, deleted_at: None, size: 0.0, preview: String::new() };
        let meta = FileMeta { id: crate::drafts::new_file_id(&meta), ..meta };
        let scope = self.scope.borrow().clone();
        let made = Document::new(&meta.name).and_then(|document| Ok((document.bytes()?, document)));
        let Ok((bytes, document)) = made else { return self.fail(EDIT_FAILED) };
        let stored = FileMeta { size: bytes.len() as f64, ..meta };
        let written = stored.clone();
        let target = scope.clone();
        self.in_background(
            move |core| core.save_file(&target, written, Some(&bytes)),
            move |app, outcome| match outcome {
                Ok(_) => app.show_document(stored, scope, document),
                Err(_) => app.fail(crate::messages::ACTION_FAILED),
            },
        );
    }

    fn open_sheet(&self, file: FileMeta) {
        if self.with_book_of(&file.id, |_| ()).is_some() {
            return self.pick_document(&file.id);
        }
        self.shell().set_dialog(Dialog::Opening);
        let scope = self.scope.borrow().clone();
        let id = file.id.clone();
        let source = scope.clone();
        self.in_background(
            move |core| load(core, &source, &id),
            move |app, loaded| {
                app.shell().set_dialog(Dialog::None);
                match loaded {
                    Loaded::Native(document) => app.show_document(file, scope, *document),
                    Loaded::Web => app.hand_over(vec![format!("{OPEN_PREFIX}{}", file.id)]),
                    Loaded::Missing => app.fail(OPEN_FAILED),
                }
            },
        );
    }

    fn show_document(&self, meta: FileMeta, scope: Scope, document: Document) {
        let Some(first) = document.sheets().find(|sheet| !sheet.hidden).map(|sheet| sheet.id.clone()) else { return self.fail(OPEN_FAILED) };
        let Ok(view) = View::new(&document, first) else { return self.fail(EDIT_FAILED) };
        let id = meta.id.clone();
        self.desk.books.borrow_mut().push(Book { meta, scope, document, view, saving: false, recovered: false, after: Vec::new(), running: Vec::new() });
        self.mark_opened(&id);
        self.pick_document(&id);
        self.offer_recovery(&id);
    }

    fn mark_opened(&self, id: &str) {
        let Some(scope) = self.with_book_of(id, |book| book.scope.clone()) else { return };
        let id = id.to_owned();
        self.in_background(
            move |core| core.update_meta(&scope, &id, MetaPatch { opened_at: Some(now_ms()), ..MetaPatch::default() }),
            |app, outcome| {
                if outcome.is_err() {
                    eprintln!("sheet: the time of opening was not recorded");
                }
                app.reload();
            },
        );
    }

    pub(crate) fn pick_document(&self, id: &str) {
        self.commit_entry();
        self.desk.brush.take();
        self.desk.current.replace(id.to_owned());
        let (width, height) = self.desk.size.get();
        if width > 0.0 && height > 0.0 {
            self.with_book(|book| book.view.resize(width, height));
        }
        let ids: Vec<String> = self.desk.books.borrow().iter().map(|book| book.meta.id.clone()).collect();
        self.core.set_open_files(&ids);
        self.core.set_active_file(Some(id));
        let sheets = self.sheets();
        if !sheets.get_open() {
            self.show_ribbon(sheets.get_ribbon());
            sheets.set_open(true);
        }
        sheets.set_focus_turn(sheets.get_focus_turn().wrapping_add(1));
        self.show_book();
    }

    pub(crate) fn keep_sheets(&self, auto_save: bool, changed: Box<dyn Fn(bool)>, recovery: Recovery) {
        self.desk.auto_save.set(auto_save);
        *self.desk.auto_save_changed.borrow_mut() = changed;
        self.desk.recovery.replace(recovery);
    }

    pub(crate) fn has_sheets(&self) -> bool {
        !self.desk.books.borrow().is_empty()
    }

    pub(crate) fn show_home(&self) {
        self.commit_entry();
        self.sheets().set_open(false);
        self.home.set_view(0);
        self.show_documents();
        self.render();
    }

    pub(crate) fn drop_document(&self, id: &str) {
        self.desk.books.borrow_mut().retain(|book| book.meta.id != id);
        let left: Vec<String> = self.desk.books.borrow().iter().map(|book| book.meta.id.clone()).collect();
        self.core.set_open_files(&left);
        match left.last() {
            Some(next) if self.sheets().get_open() && *self.desk.current.borrow() == id => {
                self.desk.typing.take();
                self.pick_document(next);
            }
            Some(next) => {
                if *self.desk.current.borrow() == id {
                    self.desk.typing.take();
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
        self.desk.typing.take();
        self.desk.fonts.take();
        self.desk.pixels.replace(SharedPixelBuffer::new(0, 0));
        self.desk.clip.take();
        self.sheets().set_picture(Image::default());
        self.show_home();
    }
}

pub(crate) use act::connect;

#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod tests;
