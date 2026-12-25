mod act;
mod cells;
mod entry;
mod export;
mod find;
mod forms;
mod grid;
mod keys;
mod menus;
mod pointer;
mod ribbon;
mod show;
mod style;

pub(crate) use menus::FONTS;
pub(crate) use show::color;
pub(crate) use act::connect;
pub(crate) use ribbon::RIBBON;

use crate::app::App;
use crate::desk::{header, Button, Facts, EDIT_FAILED};
use crate::{Act, Kind, SheetTab, Sheets};
use entry::Typing;
use office_core::FileKind;
use office_sheet::{Clip, Document, Opened, Picked, SheetError, SheetId, View};
use pointer::Drag;
use slint::{ComponentHandle, Timer, VecModel};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

pub(crate) static FACTS: Facts = Facts {
    kind: FileKind::Sheet,
    shown: Kind::Sheet,
    request: "new:sheet",
    name: "Bảng tính mới",
    ending: ".xlsx",
    preview: "",
    saved: "Đã lưu bảng tính",
    buttons: &[
        Button { act: Act::History, ..header("Lịch sử", "history") },
        header("Hàm (fx)", "code-xml"),
        header("Biểu đồ", "chart-column"),
        Button { act: Act::Save, ..header("Lưu", "save") },
        Button { filled: true, ..header("Xuất .xlsx", "download") },
        Button { act: Act::ExportCsv, ..header("CSV", "file-text") },
        header("In / PDF", "printer"),
    ],
    ribbons: &["File", "Home", "Insert", "Draw", "Page Layout", "Formulas", "Data", "Review", "View", "Automate", "Help"],
    contexts: &[],
    first_ribbon: 1,
};

pub(crate) struct Book {
    pub document: Document,
    pub view: View,
}

impl Book {
    fn new(document: Document) -> Result<Self, String> {
        let first = document.sheets().find(|sheet| !sheet.hidden).map(|sheet| sheet.id.clone()).ok_or("no sheet is shown")?;
        let view = View::new(&document, first).map_err(|error| error.to_string())?;
        Ok(Self { document, view })
    }

    pub fn blank(name: &str) -> Result<Self, String> {
        Self::new(Document::new(name).map_err(|error| error.to_string())?)
    }

    pub fn open(bytes: &[u8]) -> Result<Option<Self>, String> {
        match Document::open(bytes).map_err(|error| error.to_string())? {
            Opened::Ready(document) => Self::new(*document).map(Some),
            Opened::NeedsFullEditor(_) => Ok(None),
        }
    }
}

#[derive(Default)]
pub(crate) struct Grid {
    pub typing: RefCell<Option<Typing>>,
    pub clip: RefCell<Option<(String, Clip)>>,
    pub brush: RefCell<Option<Clip>>,
    size: Cell<(f32, f32)>,
    drag: Cell<Drag>,
    pointer: Cell<(f32, f32)>,
    tabs: Rc<VecModel<SheetTab>>,
    counting: Timer,
    gliding: Timer,
}

impl App {
    pub(crate) fn sheets(&self) -> Sheets<'_> {
        self.home.global::<Sheets>()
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
}

#[cfg(test)]
mod review_tests;
#[cfg(test)]
pub(crate) mod tests;
