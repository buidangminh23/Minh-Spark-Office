use crate::{build, Act, Ask, Options, PointerStep, Preferences, Recovery, SaveState};
use crate::app::App;
use office_core::{now_ms, Core, CoreConfig, Endpoints, FileKind, FileMeta, FirebaseConfig, Scope, WebChore};
use office_sheet::{Document, Opened, Value};
use slint::platform::Key;
use slint::{ComponentHandle, Model, SharedString};
use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

const SAMPLE: &[u8] = include_bytes!("sample.json");
pub(super) const ID: &str = "sheet-sample";

pub(crate) struct Bench {
    pub app: Rc<App>,
    pub core: Core,
    pub launched: Rc<RefCell<Vec<String>>>,
    pub folder: tempfile::TempDir,
}

pub(super) fn start(folder: &Path, core: &Core, launched: &Rc<RefCell<Vec<String>>>) -> Rc<App> {
    let sent = launched.clone();
    let launch: crate::Launch = Box::new(move |requests| {
        sent.borrow_mut().extend(requests);
        Ok(())
    });
    let options = Options { core: core.clone(), preferences: Preferences::default(), version: "1".to_owned(), launch, recovery: Recovery::new(folder.join("unsaved")), files: Vec::new(), auto_save_changed: Box::new(|_| {}), shown: Box::new(|| {}) };
    let app = build(options, false).unwrap();
    app.home.show().unwrap();
    app
}

pub(crate) fn bench() -> Bench {
    i_slint_backend_testing::init_no_event_loop();
    let folder = tempfile::tempdir().unwrap();
    let firebase = FirebaseConfig { api_key: "test".to_owned(), project_id: "test".to_owned() };
    let core = Core::open(CoreConfig { data_dir: folder.path().to_owned(), firebase, endpoints: Endpoints::default() }).unwrap();
    let meta = FileMeta { id: ID.to_owned(), name: "Báo giá.xlsx".to_owned(), kind: FileKind::Sheet, created_at: 1.0, updated_at: 1.0, opened_at: 1.0, starred: true, deleted_at: None, size: 1.0, preview: String::new() };
    core.save_file(&Scope::Drafts, meta, Some(SAMPLE)).unwrap();
    let launched = Rc::default();
    let app = start(folder.path(), &core, &launched);
    app.request(vec![format!("open:{ID}")]);
    assert!(app.editor().get_open(), "the sample must open natively");
    app.sheets().invoke_resized(1000.0, 500.0);
    Bench { app, core, launched, folder }
}

impl Bench {
    pub fn act(&self, act: Act, value: &str) {
        self.app.editor().invoke_act(act, value.into());
    }

    pub fn go(&self, address: &str) {
        self.app.sheets().invoke_go_to(address.into());
    }

    fn press(&self, key: impl Into<SharedString>, control: bool) -> bool {
        self.app.sheets().invoke_key(key.into(), control, false, false, 0)
    }

    pub fn write(&self, address: &str, text: &str) {
        self.go(address);
        let sheets = self.app.sheets();
        sheets.set_typed(text.into());
        sheets.set_entry(text.into());
        sheets.invoke_edited();
        assert!(self.press(Key::Return, false));
    }

    pub fn entry(&self, address: &str) -> String {
        self.go(address);
        self.app.sheets().get_entry().to_string()
    }

    pub fn shown(&self, row: u32, column: u32) -> String {
        self.app.with_book(|book| book.document.shown_at(&book.view.sheet, row, column).text).unwrap()
    }

    pub fn stored(&self, row: u32, column: u32) -> Value {
        let bytes = self.core.load_content(&Scope::Drafts, ID).unwrap().unwrap();
        let Ok(Opened::Ready(document)) = Document::open(&bytes) else { panic!("the saved sheet must open again") };
        let sheet = document.sheets().next().unwrap().id.clone();
        document.value_at(&sheet, row, column)
    }

    fn names(&self) -> Vec<String> {
        self.app.sheets().get_tabs().iter().map(|tab| tab.name.to_string()).collect()
    }
}

#[test]
fn typing_recalculates_undoes_and_saves() {
    let bench = bench();
    let before = bench.shown(4, 5);
    bench.write("D5", "10");
    assert_eq!(bench.shown(4, 5), "850.000");
    assert_eq!(bench.app.sheets().get_address(), "D6");
    assert_eq!(bench.app.editor().get_state(), SaveState::Unsaved);
    bench.act(Act::Undo, "");
    assert_eq!(bench.shown(4, 5), before);
    bench.act(Act::Redo, "");
    assert!(bench.press("s", true));
    assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
    assert_eq!(bench.stored(4, 5), Value::Number(850_000.0));
    let meta = bench.core.list_files(&Scope::Drafts).unwrap().remove(0);
    assert!(meta.starred && meta.updated_at > 1.0);
}

#[test]
fn clicking_cells_builds_a_formula() {
    let bench = bench();
    bench.go("I5");
    let sheets = bench.app.sheets();
    sheets.set_typed("=".into());
    sheets.set_entry("=".into());
    sheets.invoke_edited();
    let (x, y) = bench.app.with_book(|book| book.view.rect_of(office_sheet::Area::cell(5, 3))).map(|spot| (spot.x + 5.0, spot.y + 5.0)).unwrap();
    sheets.invoke_pointer(PointerStep::Press, x, y, false, false, 1);
    sheets.invoke_pointer(PointerStep::Release, x, y, false, false, 0);
    assert_eq!(sheets.get_entry(), "=D6");
    assert!(bench.press(Key::Return, false));
    assert_eq!(bench.shown(4, 8), "640");
}

#[test]
fn formats_copies_and_sheets_follow_the_ribbon() {
    let bench = bench();
    bench.go("B5:B6");
    bench.act(Act::Bold, "");
    assert!(bench.app.editor().get_tools().bold);
    bench.act(Act::Copy, "");
    bench.go("I1");
    bench.act(Act::Paste, "");
    assert_eq!(bench.entry("I2"), "Bu lông M16");
    bench.go("D5:D12");
    bench.act(Act::Total, "SUM");
    assert_eq!(bench.entry("D13"), "=SUM(D5:D12)");
    bench.act(Act::AddSheet, "");
    assert_eq!(bench.names().len(), 3);
    bench.act(Act::Undo, "");
    assert_eq!(bench.names(), ["Báo giá", "Ghi chú"]);
    bench.act(Act::DeleteSheet, "");
    bench.act(Act::DeleteSheet, "");
    assert_eq!(bench.names().len(), 1);
}

#[test]
fn every_action_runs_without_a_missing_handler() {
    let bench = bench();
    bench.go("B5:D8");
    let acts = [
        Act::Cut, Act::Paste, Act::PasteValues, Act::Painter, Act::Bigger, Act::Smaller, Act::Italic, Act::Underline, Act::Strike, Act::Top, Act::Middle, Act::Bottom, Act::Left, Act::Center, Act::Right, Act::Wrap, Act::Merge, Act::Unmerge,
        Act::MergeAcross, Act::Unmerge, Act::MergeDown, Act::Unmerge, Act::MoreDecimals, Act::FewerDecimals, Act::RowsAbove, Act::RowsBelow, Act::ColumnsLeft, Act::ColumnsRight, Act::DeleteRows, Act::DeleteColumns, Act::AutoFit, Act::HideRows,
        Act::ShowRows, Act::HideColumns, Act::ShowColumns, Act::DuplicateSheet, Act::HideSheet, Act::ShowSheet, Act::SheetLeft, Act::SheetRight, Act::FillDown, Act::FillRight, Act::Series, Act::SortUp, Act::SortDown, Act::Gridlines, Act::FormulaBar,
        Act::StatusBar, Act::ZoomIn, Act::ZoomOut, Act::ZoomReset, Act::Find, Act::ClearFormats, Act::ClearContent, Act::ClearAll,
    ];
    acts.into_iter().for_each(|act| bench.act(act, ""));
    let valued = [(Act::Border, "accounting"), (Act::Fill, "#fef08a"), (Act::Ink, "#dc2626"), (Act::Font, "Tahoma"), (Act::Size, "14"), (Act::Number, "0.0%"), (Act::Style, "5"), (Act::Table, "2"), (Act::Freeze, "1,0"), (Act::Unfreeze, "0,0"), (Act::TabColor, "#107c41")];
    valued.into_iter().for_each(|(act, value)| bench.act(act, value));
    while bench.app.editor().get_can_undo() {
        bench.act(Act::Undo, "");
    }
    assert_eq!(bench.names(), ["Báo giá", "Ghi chú"]);
    assert_eq!(bench.shown(4, 1), "Thép ống D60");
    assert_eq!(bench.shown(0, 0), "BẢNG BÁO GIÁ VẬT TƯ");
}

#[test]
fn leaving_with_changes_asks_first() {
    let bench = bench();
    bench.write("B5", "Đã sửa");
    bench.act(Act::Close, "");
    let editor = bench.app.editor();
    assert_eq!(editor.get_ask(), Ask::Leave);
    editor.invoke_cancel_ask();
    assert!(editor.get_open());
    assert!(!bench.app.may_close());
    editor.invoke_cancel_ask();
    bench.act(Act::Close, "");
    editor.invoke_answer(true);
    assert!(!editor.get_open() && !bench.app.has_documents());
    assert_eq!(bench.stored(4, 1), Value::Text("Đã sửa".into()));
}

#[test]
fn work_left_unsaved_comes_back_after_a_crash() {
    let bench = bench();
    bench.write("B5", "Chưa lưu");
    bench.app.keep_copy(ID);
    let again = start(bench.folder.path(), &bench.core, &bench.launched);
    again.request(vec![format!("open:{ID}")]);
    assert_eq!(again.editor().get_ask(), Ask::Recover);
    again.editor().invoke_answer(true);
    let text = again.with_book(|book| book.document.shown_at(&book.view.sheet, 4, 1).text);
    assert_eq!(text.as_deref(), Some("Chưa lưu"));
    assert_eq!(again.editor().get_state(), SaveState::Unsaved);
}

#[test]
fn a_copy_saved_elsewhere_is_kept_before_it_is_overwritten() {
    let bench = bench();
    bench.write("B5", "Của tôi");
    let meta = bench.core.list_files(&Scope::Drafts).unwrap().remove(0);
    let other = String::from_utf8(SAMPLE.to_vec()).unwrap().replace("Thép ống D60", "Của nơi khác");
    bench.core.save_file(&Scope::Drafts, FileMeta { updated_at: now_ms() + 5000.0, ..meta }, Some(other.as_bytes())).unwrap();
    bench.act(Act::Save, "");
    assert_eq!(bench.stored(4, 1), Value::Text("Của tôi".into()));
    let versions = String::from_utf8(bench.core.list_versions(&Scope::Drafts, ID).unwrap()).unwrap();
    assert!(versions.contains("Của nơi khác"));
}

#[test]
fn missing_features_hand_the_saved_sheet_to_the_full_editor() {
    let bench = bench();
    bench.write("B5", "Sửa trước khi chuyển");
    bench.act(Act::Full, "PivotTable");
    assert_eq!(bench.app.editor().get_ask(), Ask::Web);
    assert!(bench.launched.borrow().is_empty());
    bench.app.editor().invoke_answer(true);
    assert_eq!(*bench.launched.borrow(), [format!("open:{ID}")]);
    assert_eq!(bench.stored(4, 1), Value::Text("Sửa trước khi chuyển".into()));
}

#[test]
fn auto_save_writes_without_asking_and_tells_the_web_app() {
    let bench = bench();
    bench.act(Act::AutoSave, "");
    bench.write("B5", "Tự lưu");
    bench.act(Act::Close, "");
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    assert_eq!(bench.stored(4, 1), Value::Text("Tự lưu".into()));
    assert!(bench.core.web_chores().unwrap().iter().any(|(_, chore)| matches!(chore, WebChore::AutoSave { on: true })));
}

#[test]
fn a_new_sheet_is_stored_and_opened() {
    let bench = bench();
    bench.act(Act::Blank, "");
    assert_eq!(bench.app.editor().get_documents().row_count(), 2);
    assert_eq!(bench.core.list_files(&Scope::Drafts).unwrap().len(), 2);
    bench.write("A1", "1,5");
    assert_eq!(bench.entry("A1"), "1,5");
}

#[test]
fn finding_and_replacing_walks_the_sheet() {
    let bench = bench();
    let sheets = bench.app.sheets();
    sheets.set_find_text("thép ỐNG".into());
    sheets.invoke_find_next(false);
    assert_eq!(sheets.get_address(), "B5");
    sheets.set_replace_text("Ống thép".into());
    sheets.invoke_replace(true);
    assert_eq!(bench.shown(4, 1), "Ống thép D60");
}
