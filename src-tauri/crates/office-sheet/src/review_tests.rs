use crate::*;
use serde_json::json;

fn table(cells: &[(&str, &str)]) -> (Document, SheetId) {
    let mut document = Document::new("Thử").unwrap();
    let id = document.sheets().next().unwrap().id.clone();
    for (name, text) in cells {
        write(&mut document, &id, name, text);
    }
    (document, id)
}

fn write(document: &mut Document, id: &SheetId, name: &str, text: &str) {
    let area = Area::parse(name).unwrap();
    document.type_text(id, area.top, area.left, text).unwrap();
}

fn formula(document: &Document, id: &SheetId, name: &str) -> String {
    let area = Area::parse(name).unwrap();
    document.editable_at(id, area.top, area.left)
}

fn shown(document: &Document, id: &SheetId, name: &str) -> String {
    let area = Area::parse(name).unwrap();
    document.shown_at(id, area.top, area.left).text
}

fn with_name(target: &str) -> (Document, SheetId) {
    let data = json!({"n": {"id": "n", "name": "THUE", "localSheetId": "AllDefaultWorkbook", "formulaOrRefString": target}}).to_string();
    let content = json!({"kind": "sheet", "workbook": {"id": "w", "locale": "viVN", "sheetOrder": ["s1", "s2"], "resources": [{"name": "SHEET_DEFINED_NAME_PLUGIN", "data": data}],
        "sheets": {"s1": {"id": "s1", "name": "Lương", "cellData": {"0": {"0": {"f": "=THUE*2", "v": 20, "t": 2}}}}, "s2": {"id": "s2", "name": "Tham số", "cellData": {"1": {"0": {"v": 10, "t": 2}}}}}}});
    let Ok(Opened::Ready(document)) = Document::open(content.to_string().as_bytes()) else { panic!("must open") };
    (*document, "s1".into())
}

#[test]
fn a_long_group_is_undone_whole() {
    let (mut document, id) = table(&[]);
    document.as_one(|document| (0..250).try_for_each(|row| document.type_text(&id, row, 0, "x").map(drop))).unwrap();
    document.undo().unwrap();
    assert_eq!(document.sheet(&id).unwrap().used(), None);
    assert!(!document.can_undo());
    document.redo().unwrap();
    assert_eq!(shown(&document, &id, "A250"), "x");
}

#[test]
fn a_failed_change_leaves_the_sheet_as_it_was() {
    let (mut document, id) = table(&[("A1", "1"), ("B1", "=A1*2")]);
    let second = document.add_sheet(&id).unwrap();
    let clip = document.copy(&second, Area::cell(0, 0), true).unwrap();
    document.delete_sheet(&second).unwrap();
    let outcome = document.paste(&clip, &id, Area::cell(0, 0), Paste::All);
    assert!(outcome.is_ok(), "a cut clip that is out of date pastes as a copy");
    document.undo().unwrap();
    assert_eq!(shown(&document, &id, "B1"), "2");
}

#[test]
fn a_stale_cut_is_pasted_as_a_copy() {
    let (mut document, id) = table(&[("A1", "cũ"), ("A2", "giữ")]);
    let clip = document.copy(&id, Area::cell(0, 0), true).unwrap();
    document.restructure(&id, Axis::Rows, 0, 1, true).unwrap();
    write(&mut document, &id, "A1", "mới");
    document.paste(&clip, &id, Area::cell(4, 0), Paste::All).unwrap();
    assert_eq!((shown(&document, &id, "A1"), shown(&document, &id, "A2"), shown(&document, &id, "A5")), ("mới".into(), "cũ".into(), "cũ".into()));
}

#[test]
fn cutting_moves_the_references_to_the_cells() {
    let (mut document, id) = table(&[("A1", "5"), ("A2", "7"), ("C1", "=A1*2"), ("C2", "=SUM(A1:A2)")]);
    let second = document.add_sheet(&id).unwrap();
    write(&mut document, &second, "A1", "='Trang tính 1'!A1");
    let clip = document.copy(&id, Area::new(0, 0, 1, 0), true).unwrap();
    document.paste(&clip, &id, Area::cell(4, 1), Paste::All).unwrap();
    assert_eq!((formula(&document, &id, "C1"), formula(&document, &id, "C2")), ("=B5*2".into(), "=SUM(B5:B6)".into()));
    assert_eq!((shown(&document, &id, "C2"), shown(&document, &second, "A1")), ("12".into(), "5".into()));
    let clip = document.copy(&id, Area::new(0, 2, 1, 2), true).unwrap();
    document.paste(&clip, &second, Area::cell(4, 4), Paste::All).unwrap();
    assert_eq!(shown(&document, &second, "E6"), "12");
    assert_eq!(formula(&document, &second, "E5"), "='Trang tính 1'!B5*2");
    document.undo().unwrap();
    document.undo().unwrap();
    assert_eq!(formula(&document, &id, "C2"), "=SUM(A1:A2)");
}

#[test]
fn values_and_formats_reach_empty_cells_too() {
    let (mut document, id) = table(&[("A1", "1"), ("C1", "9"), ("C2", "8")]);
    let clip = document.copy(&id, Area::new(0, 0, 1, 0), false).unwrap();
    document.paste(&clip, &id, Area::cell(0, 2), Paste::Values).unwrap();
    assert_eq!((shown(&document, &id, "C1"), shown(&document, &id, "C2")), ("1".into(), String::new()));
    document.restyle(&id, Area::cell(1, 2), |_, _, style| drop(style.insert("bl".into(), json!(1)))).unwrap();
    document.paste(&clip, &id, Area::cell(0, 2), Paste::Formats).unwrap();
    assert!(document.sheet(&id).unwrap().cell(1, 2).is_none_or(|cell| document.style_of(Some(cell)).is_none_or(|style| !flag(Some(style), "bl"))));
}

#[test]
fn names_follow_rows_and_sheet_names() {
    let (mut document, id) = with_name("'Tham số'!$A$2");
    let params: SheetId = "s2".into();
    document.restructure(&params, Axis::Rows, 0, 3, true).unwrap();
    document.rename_sheet(&params, "Thuế 2026").unwrap();
    write(&mut document, &params, "A5", "30");
    assert_eq!(shown(&document, &id, "A1"), "60");
    let saved = String::from_utf8(document.bytes().unwrap()).unwrap();
    assert!(saved.contains("'Thuế 2026'!$A$5"), "{saved}");
    document.delete_sheet(&params).unwrap();
    assert!(shown(&document, &id, "A1").starts_with('#'));
    document.undo().unwrap();
    assert_eq!(shown(&document, &id, "A1"), "60");
}

#[test]
fn a_percent_cell_reads_plain_numbers_as_percent() {
    let (mut document, id) = table(&[("A1", "5%")]);
    write(&mut document, &id, "A1", "8");
    assert_eq!(document.value_at(&id, 0, 0), Value::Number(0.08));
    write(&mut document, &id, "A1", "0,1");
    assert_eq!(document.value_at(&id, 0, 0), Value::Number(0.1));
}

#[test]
fn odd_formulas_and_single_merges_are_harmless() {
    let (mut document, id) = table(&[("A1", "1")]);
    write(&mut document, &id, "B1", "='Lương đ");
    document.rename_sheet(&id, "Mới").unwrap();
    document.merge(&id, Area::cell(0, 0), true).unwrap();
    assert!(document.sheet(&id).unwrap().merges.is_empty());
}

#[test]
fn protected_books_go_to_the_full_editor() {
    let content = json!({"kind": "sheet", "excel": {"protection": {"structure": {}}}, "workbook": {"sheets": {"a": {"id": "a", "name": "A", "cellData": {}}}}});
    assert!(matches!(Document::open(content.to_string().as_bytes()).unwrap(), Opened::NeedsFullEditor(missing) if missing == [Missing::Protection]));
}
