use crate::*;
use serde_json::{json, Value as Json};

const LAYERED: &str = r##"{"kind":"sheet","workbook":{"id":"w","name":"Cột","locale":"viVN","sheetOrder":["s"],
"styles":{"money":{"n":{"pattern":"#,##0"},"bl":1,"bg":{"rgb":"#FFFF00"}},"plain":{"bl":null},"line":{"it":1}},
"sheets":{"s":{"id":"s","name":"Bảng","rowCount":20,"columnCount":6,
"cellData":{"0":{"1":{"v":1500,"t":2},"2":{"v":1500,"t":2}},"1":{"1":{"v":2500,"t":2,"s":"plain"}}},
"rowData":{"5":{"s":"line"}},"columnData":{"1":{"w":90,"s":"money"},"3":{"s":{"it":1}}}}}}}"##;

fn layered() -> (Document, SheetId) {
    match Document::open(LAYERED.as_bytes()).unwrap() {
        Opened::Ready(document) => (*document, "s".into()),
        Opened::NeedsFullEditor(missing) => panic!("needs the full editor: {missing:?}"),
    }
}

fn place(name: &str) -> (u32, u32) {
    let area = Area::parse(name).unwrap();
    (area.top, area.left)
}

fn text(document: &Document, id: &SheetId, name: &str) -> String {
    let (row, column) = place(name);
    document.shown_at(id, row, column).text
}

fn is_on(document: &Document, id: &SheetId, name: &str, key: &str) -> bool {
    let (row, column) = place(name);
    flag(Some(&document.shown_style(id, row, column)), key)
}

fn saved(document: &Document) -> Json {
    serde_json::from_slice(&document.bytes().unwrap()).unwrap()
}

#[test]
fn a_column_format_reaches_cells_without_their_own() {
    let (mut document, id) = layered();
    assert_eq!((text(&document, &id, "B1"), text(&document, &id, "C1")), ("1.500".to_owned(), "1500".to_owned()));
    assert!(is_on(&document, &id, "B1", "bl") && is_on(&document, &id, "B9", "bl") && !is_on(&document, &id, "C1", "bl"));
    assert!(!is_on(&document, &id, "B2", "bl"));
    assert_eq!(text(&document, &id, "B2"), "2.500");
    assert!(is_on(&document, &id, "B6", "bl") && is_on(&document, &id, "B6", "it") && is_on(&document, &id, "A6", "it"));
    assert!(is_on(&document, &id, "D4", "it"));
    document.type_text(&id, 8, 1, "7000").unwrap();
    assert_eq!(text(&document, &id, "B9"), "7.000");
}

#[test]
fn a_cell_can_drop_what_its_column_gives() {
    let (mut document, id) = layered();
    document.restyle(&id, Area::parse("B1").unwrap(), |_, _, style| set_flag(style, "bl", false)).unwrap();
    assert!(!is_on(&document, &id, "B1", "bl"));
    assert_eq!(text(&document, &id, "B1"), "1.500");
    document.restyle(&id, Area::parse("B1").unwrap(), |_, _, style| set_flag(style, "bl", true)).unwrap();
    assert!(is_on(&document, &id, "B1", "bl"));
    document.restyle(&id, Area::parse("B1").unwrap(), |_, _, style| style.clear()).unwrap();
    assert!(!is_on(&document, &id, "B1", "bl"));
    assert_eq!(text(&document, &id, "B1"), "1500");
    assert!(is_on(&document, &id, "B3", "bl"));
    for _ in 0..3 {
        document.undo().unwrap();
    }
    assert!(is_on(&document, &id, "B1", "bl"));
    assert_eq!(text(&document, &id, "B1"), "1.500");
}

#[test]
fn copies_carry_the_look_into_and_out_of_a_formatted_column() {
    let (mut document, id) = layered();
    let clip = document.copy(&id, Area::parse("B1").unwrap(), false).unwrap();
    document.paste(&clip, &id, Area::parse("E1").unwrap(), Paste::All).unwrap();
    assert_eq!(text(&document, &id, "E1"), "1.500");
    assert!(is_on(&document, &id, "E1", "bl"));
    let clip = document.copy(&id, Area::parse("C1").unwrap(), false).unwrap();
    document.paste(&clip, &id, Area::parse("B4").unwrap(), Paste::All).unwrap();
    assert_eq!(text(&document, &id, "B4"), "1500");
    assert!(!is_on(&document, &id, "B4", "bl"));
    document.fill(&id, Area::parse("B1").unwrap(), Area::parse("B1:C1").unwrap(), false).unwrap();
    assert_eq!(text(&document, &id, "C1"), "1.500");
    assert!(is_on(&document, &id, "C1", "bl"));
    document.fill(&id, Area::parse("B1").unwrap(), Area::parse("B1:B3").unwrap(), false).unwrap();
    assert!(document.sheet(&id).unwrap().cell(2, 1).is_some_and(|cell| cell.style == StyleRef::None));
}

#[test]
fn inserted_and_deleted_columns_take_their_format_along() {
    let (mut document, id) = layered();
    document.restructure(&id, Axis::Columns, 0, 1, true).unwrap();
    assert!(is_on(&document, &id, "C9", "bl") && !is_on(&document, &id, "B9", "bl"));
    document.restructure(&id, Axis::Columns, 3, 1, true).unwrap();
    assert!(is_on(&document, &id, "D9", "bl"));
    document.restructure(&id, Axis::Columns, 2, 2, false).unwrap();
    assert!((0..6).all(|column| !flag(Some(&document.shown_style(&id, 8, column)), "bl")));
    for _ in 0..3 {
        document.undo().unwrap();
    }
    assert!(is_on(&document, &id, "B9", "bl"));
}

#[test]
fn saving_keeps_the_column_format() {
    let (mut document, id) = layered();
    document.type_text(&id, 9, 0, "Xong").unwrap();
    let saved = saved(&document);
    let columns = &saved["workbook"]["sheets"]["s"]["columnData"];
    assert_eq!(columns["1"], json!({"w": 90, "s": "money"}));
    let named = columns["3"]["s"].as_str().unwrap();
    assert_eq!(saved["workbook"]["styles"][named], json!({"it": 1}));
    assert_eq!(saved["workbook"]["sheets"]["s"]["cellData"]["1"]["1"]["s"], "plain");
    assert_eq!(saved["workbook"]["styles"]["plain"], json!({"bl": null}));
}
