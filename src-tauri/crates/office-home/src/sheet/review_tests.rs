use super::tests::{bench, start, ID};
use crate::{Act, Ask};
use office_core::{now_ms, FileMeta, Scope};
use office_sheet::Value;

const OLDER: &str = "Soạn dở";

#[test]
fn putting_off_the_recovery_question_keeps_the_copy() {
    let bench = bench();
    bench.write("B5", OLDER);
    bench.app.keep_copy(ID);
    let again = start(bench.folder.path(), &bench.core, &bench.launched);
    again.request(vec![format!("open:{ID}")]);
    again.sheets().invoke_cancel_ask();
    again.sheets().invoke_act(Act::Bold, "".into());
    again.keep_copy(ID);
    again.sheets().invoke_act(Act::Save, "".into());
    let third = start(bench.folder.path(), &bench.core, &bench.launched);
    third.request(vec![format!("open:{ID}")]);
    assert_eq!(third.sheets().get_ask(), Ask::Recover);
    third.sheets().invoke_answer(true);
    assert_eq!(third.with_book(|book| book.document.shown_at(&book.view.sheet, 4, 1).text).as_deref(), Some(OLDER));
}

#[test]
fn a_recovered_copy_never_replaces_newer_work_without_a_version() {
    let bench = bench();
    bench.write("B5", OLDER);
    bench.app.keep_copy(ID);
    let meta = bench.core.list_files(&Scope::Drafts).unwrap().remove(0);
    let newer = String::from_utf8(bench.core.load_content(&Scope::Drafts, ID).unwrap().unwrap()).unwrap().replace("Thép ống D60", "Bản mới hơn");
    bench.core.save_file(&Scope::Drafts, FileMeta { updated_at: now_ms(), ..meta }, Some(newer.as_bytes())).unwrap();
    let again = start(bench.folder.path(), &bench.core, &bench.launched);
    again.request(vec![format!("open:{ID}")]);
    again.sheets().invoke_answer(true);
    again.sheets().invoke_act(Act::Save, "".into());
    assert_eq!(bench.stored(4, 1), Value::Text(OLDER.into()));
    assert!(String::from_utf8(bench.core.list_versions(&Scope::Drafts, ID).unwrap()).unwrap().contains("Bản mới hơn"));
}

#[test]
fn refusing_to_save_is_undone_when_leaving_is_called_off() {
    let bench = bench();
    bench.act(Act::Blank, "");
    bench.write("A1", "một");
    bench.act(Act::PickTab, ID);
    bench.write("B5", "hai");
    assert!(!bench.app.may_close());
    let sheets = bench.app.sheets();
    sheets.invoke_answer(false);
    assert_eq!(sheets.get_ask(), Ask::Leave);
    sheets.invoke_cancel_ask();
    assert_eq!(bench.app.desk.books.borrow().iter().filter(|book| book.document.is_changed()).count(), 2);
}

#[test]
fn a_failed_handover_keeps_what_was_given_up() {
    let bench = bench();
    bench.write("B5", "Chưa lưu");
    bench.app.hand_over(vec!["open:other".to_owned()]);
    bench.app.sheets().invoke_answer(false);
    assert!(bench.app.may_close(), "the editor is taking over");
    bench.app.opening_failed();
    assert!(bench.app.has_unsaved_sheets() && !bench.app.may_close());
}

#[test]
fn a_new_sheet_beside_another_has_a_visible_grid() {
    let bench = bench();
    bench.act(Act::Blank, "");
    let (width, height) = bench.app.with_book(|book| book.view.visible()).unwrap();
    assert!(width > 500.0 && height > 300.0);
}

#[test]
fn closing_a_tab_from_home_forgets_it_as_the_current_one() {
    let bench = bench();
    bench.act(Act::Blank, "");
    let closed = bench.app.desk.current.borrow().clone();
    bench.act(Act::Home, "");
    bench.act(Act::Close, &closed);
    assert_eq!(*bench.app.desk.current.borrow(), ID);
    assert!(!bench.app.sheets().get_open());
}

#[test]
fn sorting_one_column_moves_whole_rows_and_refuses_merges() {
    let bench = bench();
    bench.act(Act::Blank, "");
    [("A1", "b"), ("B1", "2"), ("A2", "a"), ("B2", "1")].into_iter().for_each(|(cell, text)| bench.write(cell, text));
    bench.go("A1:A2");
    bench.act(Act::SortUp, "");
    assert_eq!((bench.shown(0, 0), bench.shown(0, 1)), ("a".into(), "1".into()));
    bench.write("C1", "x");
    bench.go("C1:C2");
    bench.act(Act::Merge, "");
    bench.go("A1:A2");
    bench.act(Act::SortDown, "");
    assert_eq!(bench.shown(0, 0), "a");
}

#[test]
fn a_series_counts_on_from_a_decimal() {
    let bench = bench();
    bench.act(Act::Blank, "");
    bench.write("A1", "1,125");
    bench.go("A1:A3");
    bench.act(Act::Series, "");
    assert_eq!((bench.shown(0, 0), bench.shown(2, 0)), ("1,125".into(), "3,125".into()));
}

#[test]
fn totals_skip_filled_cells() {
    let bench = bench();
    bench.act(Act::Blank, "");
    [("A1", "1"), ("A2", "2"), ("A3", "giữ")].into_iter().for_each(|(cell, text)| bench.write(cell, text));
    bench.go("A1:A2");
    bench.act(Act::Total, "SUM");
    assert_eq!((bench.shown(2, 0), bench.shown(3, 0)), ("giữ".into(), "3".into()));
    [("C1", "4"), ("C2", "5")].into_iter().for_each(|(cell, text)| bench.write(cell, text));
    bench.go("C1:C3");
    bench.act(Act::Total, "SUM");
    assert_eq!(bench.entry("C3"), "=SUM(C1:C2)");
}

#[test]
fn a_formula_filled_everywhere_follows_each_row() {
    let bench = bench();
    bench.act(Act::Blank, "");
    [("A1", "1"), ("A2", "2")].into_iter().for_each(|(cell, text)| bench.write(cell, text));
    bench.go("B1:B2");
    let sheets = bench.app.sheets();
    sheets.set_typed("=A1*10".into());
    sheets.set_entry("=A1*10".into());
    sheets.invoke_edited();
    bench.app.commit_everywhere();
    assert_eq!((bench.shown(0, 1), bench.shown(1, 1)), ("10".into(), "20".into()));
}

#[test]
fn a_formula_can_point_at_another_sheet() {
    let bench = bench();
    bench.go("I5");
    let sheets = bench.app.sheets();
    sheets.set_typed("=".into());
    sheets.set_entry("=".into());
    sheets.invoke_edited();
    let other = bench.app.with_book(|book| book.document.sheets().nth(1).unwrap().id.to_string()).unwrap();
    bench.act(Act::PickSheet, &other);
    let (x, y) = bench.app.with_book(|book| book.view.rect_of(office_sheet::Area::cell(0, 0))).map(|spot| (spot.x + 5.0, spot.y + 5.0)).unwrap();
    sheets.invoke_pointer(crate::PointerStep::Press, x, y, false, false, 1);
    sheets.invoke_pointer(crate::PointerStep::Release, x, y, false, false, 0);
    assert_eq!(sheets.get_entry(), "='Ghi chú'!A1");
    bench.app.commit_entry();
    assert_eq!(bench.entry("I5"), "='Ghi chú'!A1");
}

#[test]
fn going_past_the_sheet_and_formatting_a_column_stay_inside_it() {
    let bench = bench();
    bench.act(Act::Blank, "");
    bench.go("B2");
    bench.go("A9999999");
    assert_eq!(bench.app.sheets().get_address(), "B2");
    let rows = bench.app.with_book(|book| book.document.sheet(&book.view.sheet).unwrap().row_count).unwrap();
    bench.go(&format!("A1:A{rows}"));
    bench.act(Act::Bold, "");
    bench.go("A7");
    assert!(bench.app.sheets().get_tools().bold);
}
