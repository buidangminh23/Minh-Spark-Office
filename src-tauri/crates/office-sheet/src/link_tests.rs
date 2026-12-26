use crate::formula::Axis;
use crate::*;
use serde_json::{json, Value as Json};

fn source(model: Json, ranges: Json) -> Json {
    let filters = json!({ "s": model }).to_string();
    json!({"kind": "sheet", "workbook": {"id": "w", "locale": "viVN", "sheetOrder": ["s", "t"], "styles": {"blue": {"cl": {"rgb": "#0000FF"}, "ul": {"s": 1}}},
        "resources": [{"name": "SHEET_FILTER_PLUGIN", "data": filters}],
        "sheets": {"t": {"id": "t", "name": "Kê", "rowCount": 9, "columnCount": 5, "cellData": {}},
            "s": {"id": "s", "name": "Bìa", "rowCount": 20, "columnCount": 6, "mergeData": [{"startRow": 2, "endRow": 2, "startColumn": 0, "endColumn": 1}], "cellData": {
                "0": {"0": {"v": "Trang chủ", "t": 1, "s": "blue", "p": {"id": "xl-link-1-1-text", "documentStyle": {}, "body": {"dataStream": "Trang chủ\r\n", "textRuns": [{"st": 0, "ed": 9, "ts": {"cl": {"rgb": "#0000FF"}, "ul": {"s": 1}}}], "paragraphs": [{"startIndex": 9}], "customRanges": ranges}}}},
                "2": {"0": {"v": "Kê", "t": 1, "p": {"id": "xl-link-1-2-text", "body": {"dataStream": "Kê\r\n", "customRanges": link("#gid=t&range=B2:C3")}}}},
                "3": {"0": {"v": "Mất", "t": 1, "p": {"id": "own", "body": {"dataStream": "Mất\r\n", "customRanges": link("#gid=gone&range=A1")}}}}}}}}})
}

fn link(url: &str) -> Json {
    json!([{ "startIndex": 0, "endIndex": 1, "rangeId": "r", "rangeType": 0, "properties": { "url": url } }])
}

fn plain_filter() -> Json {
    json!({ "ref": { "startRow": 4, "endRow": 9, "startColumn": 1, "endColumn": 3 }, "filterColumns": [] })
}

fn opened(source: &Json) -> Opened {
    Document::open(source.to_string().as_bytes()).unwrap()
}

fn ready() -> (Document, SheetId) {
    match opened(&source(plain_filter(), link("https://a.vn"))) {
        Opened::Ready(document) => (*document, "s".into()),
        Opened::NeedsFullEditor(missing) => panic!("needs the full editor: {missing:?}"),
    }
}

fn cell(document: &Document, row: &str) -> Json {
    serde_json::from_slice::<Json>(&document.bytes().unwrap()).unwrap()["workbook"]["sheets"]["s"]["cellData"][row]["0"].clone()
}

#[test]
fn links_name_an_address_or_a_place() {
    let (document, id) = ready();
    assert_eq!(document.link_at(&id, 0, 0), Some(Target::Address("https://a.vn".to_owned())));
    assert_eq!(document.link_at(&id, 2, 1), Some(Target::Place("t".into(), Area::new(1, 1, 2, 2))));
    assert_eq!((document.link_at(&id, 3, 0), document.link_at(&id, 1, 0)), (Some(Target::Gone), None));
}

#[test]
fn a_linked_cell_keeps_its_link_and_follows_new_formats() {
    let (mut document, id) = ready();
    document.type_text(&id, 0, 0, "Sổ 😀").unwrap();
    document.restyle(&id, Area::cell(0, 0), |_, _, style| {
        set_flag(style, "bl", true);
        style.remove("ul");
    }).unwrap();
    let rich = cell(&document, "0")["p"].clone();
    assert_eq!((&rich["body"]["dataStream"], &rich["body"]["customRanges"][0]["endIndex"]), (&json!("Sổ 😀\r\n"), &json!(4)));
    assert_eq!(rich["body"]["textRuns"], json!([{ "st": 0, "ed": 5, "ts": { "bl": 1, "cl": { "rgb": "#0000FF" } } }]));
    document.unlink(&id, Area::new(0, 0, 3, 0)).unwrap();
    assert_eq!((document.link_at(&id, 0, 0), document.link_at(&id, 3, 0)), (None, None));
    assert_eq!((&cell(&document, "0")["p"], &cell(&document, "3")["p"]["body"]["dataStream"]), (&Json::Null, &json!("Mất\r\n")));
    document.undo().unwrap();
    assert!(document.link_at(&id, 0, 0).is_some());
}

#[test]
fn a_filter_range_moves_with_rows_and_sheets() {
    let (mut document, id) = ready();
    assert_eq!(document.filter_area(&id), Some(Area::new(4, 1, 9, 3)));
    document.restructure(&id, Axis::Rows, 0, 2, true).unwrap();
    document.restructure(&id, Axis::Columns, 2, 1, false).unwrap();
    assert_eq!(document.filter_area(&id), Some(Area::new(6, 1, 11, 2)));
    let copy = document.duplicate_sheet(&id).unwrap();
    assert_eq!(document.filter_area(&copy), document.filter_area(&id));
    document.restructure(&id, Axis::Rows, 6, 1, false).unwrap();
    assert_eq!(document.filter_area(&id), None);
    document.undo().unwrap();
    assert!(document.filter_area(&id).is_some());
    document.delete_sheet(&copy).unwrap();
    assert!(document.filter_area(&copy).is_none() && document.filter_area(&id).is_some());
}

#[test]
fn the_header_of_a_filter_has_buttons() {
    let (document, id) = ready();
    let mut view = View::new(&document, id).unwrap();
    view.resize(900.0, 600.0);
    let button = view.filter_button(4, 1).unwrap();
    assert_eq!(view.hit(button.x + 5.0, button.y + 5.0), Hit::Filter(4, 1));
    assert_eq!(view.hit(button.x - 5.0, button.y + 5.0), Hit::Cell(4, 1));
    assert!(view.filter_button(4, 0).is_none() && view.filter_button(5, 1).is_none());
}

#[test]
fn filters_with_criteria_and_other_ranges_need_the_full_editor() {
    let filtering = json!({ "ref": plain_filter()["ref"], "filterColumns": [{ "colId": 1, "filters": { "filters": ["x"] } }] });
    assert!(matches!(opened(&source(filtering, link("https://a.vn"))), Opened::NeedsFullEditor(missing) if missing == [Missing::Filters]));
    let mention = json!([{ "startIndex": 0, "endIndex": 1, "rangeId": "r", "rangeType": 1, "properties": { "url": "x" } }]);
    assert!(matches!(opened(&source(plain_filter(), mention)), Opened::NeedsFullEditor(missing) if missing == [Missing::RichObjects]));
}
