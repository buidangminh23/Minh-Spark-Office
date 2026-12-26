mod act;
mod blocks;
mod checks;
mod clip;
mod covers;
mod designmenus;
mod drawing;
mod equations;
mod figureforms;
mod figures;
mod filetools;
mod find;
mod format;
mod forms;
mod guardforms;
mod iconforms;
mod inking;
mod insertforms;
mod keys;
mod mailforms;
mod menus;
mod mergefinish;
mod mergeforms;
mod mergelist;
mod mergepane;
mod page;
mod pagemenus;
mod painter;
mod picmenus;
mod penforms;
mod pictures;
mod picturetools;
mod pointer;
mod pulling;
mod readytables;
mod quickitems;
mod quickmenu;
mod refforms;
mod refmenus;
mod refs;
mod retouchform;
mod review;
mod reviewpane;
mod ribbon;
mod shortcuts;
mod show;
mod sourcetools;
mod speech;
mod styleforms;
mod tableforms;
mod tabletools;
mod templates;
mod viewtools;
mod wordforms;
mod wordtools;
mod wordart;

pub(crate) use act::connect;
pub(crate) use checks::older_text;
pub(crate) use ribbon::{CONTEXTS, RIBBON};

pub(crate) use pointer::{is_link, NOT_A_LINK};
use crate::app::App;
use crate::desk::{header, Button, Facts, Paper};
use crate::{Act, Docs, Kind};
use clip::Copied;
use office_core::FileKind;
use office_doc::{Autocorrect, DocError, Document, Format, Grain, Opened, Selection, View};
use office_paint::Fonts;
use slint::{ComponentHandle, Timer};
use std::cell::{Cell, RefCell};
use std::time::Instant;

pub(crate) static FACTS: Facts = Facts {
    kind: FileKind::Doc,
    shown: Kind::Doc,
    request: "new:doc",
    name: "Tài liệu mới",
    ending: ".docx",
    preview: "",
    saved: "Đã lưu tài liệu",
    buttons: &[Button { act: Act::History, ..header("Lịch sử", "history") }, Button { act: Act::Save, ..header("Lưu", "save") }, Button { act: Act::Print, ..header("In", "printer") }, Button { act: Act::ExportOffice, filled: true, ..header("Xuất .docx", "download") }],
    ribbons: &["Tệp", "Trang đầu", "Chèn", "Vẽ", "Thiết kế", "Bố cục", "Tham chiếu", "Gửi thư", "Xem lại", "Xem"],
    contexts: CONTEXTS,
    first_ribbon: 1,
};

pub(crate) struct Writing {
    pub document: Document,
    pub view: View,
    fitted: bool,
    tracked: bool,
    merge: mergelist::Merge,
}

fn told(error: DocError) -> String {
    error.to_string()
}

impl Writing {
    fn new(document: Document) -> Self {
        let view = View::unlaid(&document, "");
        Self { document, view, fitted: false, tracked: false, merge: mergelist::Merge::default() }
    }

    pub fn blank() -> Result<Self, String> {
        Document::new().map(Self::new).map_err(told)
    }

    pub fn open(bytes: &[u8]) -> Result<Option<Self>, String> {
        match Document::open(bytes).map_err(told)? {
            Opened::Ready(document) => Ok(Some(Self::new(*document))),
            Opened::NeedsFullEditor(_) => Ok(None),
        }
    }

    fn show_merge(&mut self) {
        let shown = self.merge.shown.zip(self.merge.list.as_ref());
        let values = shown.map(|(position, list)| self.document.merge_preview(list, position));
        self.view.show_merge(values, self.merge.lit);
    }

    pub fn swap(&mut self, mut document: Document) {
        document.select(self.document.selection().clone());
        self.document = document;
        self.view.set_marks(Vec::new(), None);
    }
}

struct Dragging {
    origin: Selection,
    grain: Grain,
}

#[derive(Default)]
pub(crate) struct Screen {
    size: Cell<(f32, f32)>,
    pointer: Cell<(f32, f32)>,
    dragging: RefCell<Option<Dragging>>,
    pull: Cell<Option<pulling::Pull>>,
    scrolling: Timer,
    doubled: Cell<Option<Instant>>,
    counting: Timer,
    copied: RefCell<Option<Copied>>,
    brush: RefCell<Option<Format>>,
    pane: reviewpane::Pane,
    aloud: RefCell<Option<speech::Aloud>>,
    turn: Cell<u64>,
    inking: inking::Inking,
    blocks: RefCell<Option<Vec<serde_json::Value>>>,
    case_turn: Cell<usize>,
    quick: RefCell<Option<quickmenu::Quick>>,
    rules: RefCell<Autocorrect>,
}

impl App {
    pub(crate) fn docs(&self) -> Docs<'_> {
        self.home.global::<Docs>()
    }

    pub(crate) fn with_writing<T>(&self, work: impl FnOnce(&mut Writing) -> T) -> Option<T> {
        self.with_tab(|tab| if let Paper::Doc(writing) = &mut tab.paper { Some(work(writing)) } else { None })?
    }

    fn with_page<T>(&self, work: impl FnOnce(&mut Writing, &mut Fonts) -> T) -> Option<T> {
        let mut fonts = self.desk.fonts.borrow_mut();
        let fonts = fonts.get_or_insert_with(Fonts::new);
        self.with_writing(|writing| work(writing, fonts))
    }

    fn change_doc(&self, work: impl FnOnce(&mut Document)) {
        if self.docs().get_reading() {
            return;
        }
        let author = self.doc_author();
        self.with_page(|writing, fonts| {
            let tracked = writing.is_tracked();
            writing.document.set_tracking(tracked.then_some(&author));
            work(&mut writing.document);
            writing.view.reveal(&writing.document, fonts);
        });
        self.touched();
    }

    fn look_at_doc(&self, work: impl FnOnce(&mut Writing, &mut Fonts)) {
        self.with_page(work);
        self.show_writing();
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod page_tests;
#[cfg(test)]
mod refs_tests;
#[cfg(test)]
mod picture_tests;
#[cfg(test)]
mod viewtools_tests;
#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod checks_tests;
#[cfg(test)]
mod merge_tests;
#[cfg(test)]
mod wordtools_tests;
#[cfg(test)]
mod quickmenu_tests;
