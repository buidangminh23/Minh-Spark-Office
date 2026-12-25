mod act;
mod edit;
mod export;
mod forms;
mod keys;
mod paint;
mod ribbon;
mod show;
mod words;

pub(crate) use act::connect;
pub(crate) use ribbon::RIBBON;

use crate::app::App;
use crate::desk::{header, Button, Facts, Paper};
use crate::{Act, Kind, PageThumb, Pdf};
use office_core::FileKind;
use office_pdf::{Document, Opened, Picture, Studio, View};
use slint::{ComponentHandle, VecModel};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) static FACTS: Facts = Facts {
    kind: FileKind::Pdf,
    shown: Kind::Pdf,
    request: "new:pdf",
    name: "Tài liệu mới",
    ending: ".pdf",
    preview: "23 PDF — Bộ công cụ xử lý và ký số PDF chuyên nghiệp",
    saved: "Đã lưu tài liệu PDF",
    buttons: &[
        Button { act: Act::ImportFile, ..header("Mở tệp PDF", "upload") },
        Button { act: Act::History, ..header("Lịch sử", "history") },
        Button { act: Act::Save, ..header("Lưu", "save") },
        Button { act: Act::ExportFile, filled: true, ..header("Tải xuống PDF", "download") },
        Button { act: Act::Print, ..header("In", "printer") },
    ],
    ribbons: &["File", "Home", "23 PDF", "Insert", "View", "Tools", "Help"],
    contexts: &[],
    first_ribbon: 2,
};

fn next_round() -> u64 {
    static ROUNDS: AtomicU64 = AtomicU64::new(0);
    ROUNDS.fetch_add(1, Ordering::Relaxed)
}

pub(crate) struct Reader {
    pub document: Document,
    pub view: View,
    studio: Option<Studio>,
    round: u64,
    pictures: HashMap<usize, Picture>,
    thumbed: HashSet<usize>,
    failed: HashSet<usize>,
}

impl Reader {
    fn new(document: Document) -> Self {
        let view = View::new(document.pages());
        Self { document, view, studio: None, round: next_round(), pictures: HashMap::new(), thumbed: HashSet::new(), failed: HashSet::new() }
    }

    pub fn blank() -> Result<Self, String> {
        Document::blank().map(Self::new).map_err(|error| error.to_string())
    }

    pub fn from_file(file: Vec<u8>) -> Result<Self, String> {
        Document::from_file(file).map(Self::new).map_err(|error| error.to_string())
    }

    pub fn open(bytes: &[u8]) -> Result<Option<Self>, String> {
        match Document::open(bytes).map_err(|error| error.to_string())? {
            Opened::Ready(document) => Ok(Some(Self::new(document))),
            Opened::NeedsFullEditor => Ok(None),
        }
    }

    pub fn swap(&mut self, document: Document) {
        self.document = document;
        self.follow_document();
    }

    fn follow_document(&mut self) {
        self.view.show_pages(self.document.pages());
        self.rest();
    }

    fn rest(&mut self) {
        self.studio = None;
        self.round = next_round();
        self.pictures.clear();
        self.thumbed.clear();
        self.failed.clear();
    }
}

#[derive(Default)]
pub(crate) struct Screen {
    size: Cell<(f32, f32)>,
    seen: Cell<(f32, f32)>,
    round: Cell<Option<u64>>,
    thumbs: Rc<VecModel<PageThumb>>,
}

impl App {
    pub(crate) fn pages(&self) -> Pdf<'_> {
        self.home.global::<Pdf>()
    }

    fn with_reader<T>(&self, work: impl FnOnce(&mut Reader) -> T) -> Option<T> {
        self.with_tab(|tab| if let Paper::Pdf(reader) = &mut tab.paper { Some(work(reader)) } else { None })?
    }

    pub(crate) fn rest_readers(&self, but: Option<&str>) {
        for tab in self.desk.tabs.borrow_mut().iter_mut().filter(|tab| Some(tab.meta.id.as_str()) != but) {
            if let Paper::Pdf(reader) = &mut tab.paper {
                reader.rest();
            }
        }
        self.reader.round.set(None);
    }
}

#[cfg(test)]
mod tests;
