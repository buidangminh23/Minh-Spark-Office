use crate::samples::{open, single, text_of};
use crate::{CellChange, CellRange, Document, Erase, Pointer, TableChange, TextAlign, TextChange, View};
use office_paint::{Color, Fonts};
use serde_json::{json, Value};

const TABLE: &str = r##"{"id":"t","type":"table","x":0,"y":0,"width":50,"height":50,"tableRows":3,"tableCols":3,"tableData":[["a","b","c"],["d","e","f"],["g","h","i"]],"tableHeaderRow":true,"tableColumnWidths":[1,1,2],"tableRowHeights":[1,1,1],"tableCellStyles":[[{"fill":"#111111"}],[],[{"bold":true,"other":7}]],"kept":{"x":1.50}}"##;

fn table() -> Document {
    open(&single(TABLE))
}

fn change(document: &mut Document, range: CellRange, change: TableChange) -> bool {
    document.change_table(0, &"t".into(), range, change).unwrap()
}

fn field(document: &Document, key: &str) -> Value {
    serde_json::from_str(open(&text_of(document)).element(0, "t").unwrap().fields.raw(key).unwrap().get()).unwrap()
}

fn cell(x: f32, y: f32, clicks: u32, extend: bool) -> Pointer {
    Pointer { x: 32.0 + x, y: 32.0 + y, clicks, extend }
}

#[test]
fn rows_and_columns_come_and_go() {
    let mut document = table();
    assert!(change(&mut document, CellRange::cell(0, 0), TableChange::RowBelow));
    assert_eq!(field(&document, "tableData")[1], json!(["", "", ""]));
    assert_eq!(field(&document, "tableCellStyles")[1][0], json!({}));
    assert!(change(&mut document, CellRange::cell(1, 2), TableChange::ColumnRight));
    assert_eq!((field(&document, "tableCols"), field(&document, "tableColumnWidths")), (json!(4), json!([1, 1, 2, 2])));
    assert!(change(&mut document, CellRange { top: 1, left: 0, bottom: 2, right: 0 }, TableChange::DeleteRows));
    assert!(change(&mut document, CellRange::cell(0, 1), TableChange::DeleteColumns));
    assert_eq!(field(&document, "tableData"), json!([["a", "c", ""], ["g", "i", ""]]));
    assert_eq!(field(&document, "tableCellStyles")[1][0]["other"], json!(7));
    assert!(!change(&mut document, CellRange { top: 0, left: 0, bottom: 1, right: 0 }, TableChange::DeleteRows));
    (0..4).for_each(|_| drop(document.undo()));
    assert_eq!(text_of(&document), text_of(&table()));
}

#[test]
fn cells_are_merged_and_split() {
    let mut document = table();
    let square = CellRange { top: 0, left: 0, bottom: 1, right: 1 };
    assert!(change(&mut document, square, TableChange::Merge));
    assert_eq!(field(&document, "tableMerges"), json!([{"row":0,"col":0,"rowSpan":2,"colSpan":2}]));
    assert_eq!(field(&document, "tableData")[0][0], json!("a\nb\nd\ne"));
    assert!(change(&mut document, CellRange::cell(2, 0), TableChange::ColumnRight));
    assert_eq!(field(&document, "tableMerges")[0]["colSpan"], json!(3));
    assert!(change(&mut document, CellRange::cell(0, 0), TableChange::DeleteRows) && field(&document, "tableMerges") == json!([]));
    document.undo();
    document.undo();
    assert!(change(&mut document, CellRange::cell(1, 1), TableChange::Split { rows: 2, columns: 2 }));
    assert_eq!(field(&document, "tableMerges"), json!([]));
    assert!(change(&mut document, CellRange::cell(2, 2), TableChange::Split { rows: 1, columns: 2 }));
    assert_eq!(field(&document, "tableColumnWidths"), json!([1, 1, 1, 1]));
    assert_eq!(field(&document, "tableMerges").as_array().unwrap().len(), 2);
    assert!(!change(&mut document, CellRange::cell(0, 0), TableChange::Split { rows: 1, columns: 90 }));
}

#[test]
fn cells_take_their_own_look() {
    let mut document = table();
    let row = CellRange { top: 1, left: 0, bottom: 1, right: 2 };
    for change in [CellChange::Fill(Color::rgb(1, 2, 3)), CellChange::Bold(true), CellChange::Size(20.0), CellChange::Align(TextAlign::Left)] {
        document.change_cells(0, &"t".into(), row, &change).unwrap();
    }
    assert_eq!(field(&document, "tableCellStyles")[1][2], json!({"fill":"#010203","bold":true,"fontSize":20,"align":"left"}));
    document.set_table_colors(0, &["t".into()], ("#0078D4", "#FFFFFF")).unwrap();
    assert_eq!((field(&document, "tableHeaderColor"), field(&document, "tableCellStyles")[0][0].clone()), (json!("#0078D4"), json!({})));
    document.set_table_header(0, &["t".into()], false).unwrap();
    assert_eq!(field(&document, "tableHeaderRow"), json!(false));
}

#[test]
fn a_cell_is_typed_into_on_the_slide() {
    let mut document = table();
    let (mut view, mut fonts) = (View::new(&document), Fonts::new());
    view.resize(1024.0, 604.0, 1.0);
    view.press(&mut document, &mut fonts, cell(20.0, 20.0, 2, false)).unwrap();
    view.release(&mut document);
    view.type_text(&mut document, &mut fonts, "x\u{301}").unwrap();
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.type_text(&mut document, &mut fonts, "y").unwrap();
    assert_eq!(field(&document, "tableData")[0][0], json!("axy"));
    assert!(view.caret(&document, &mut fonts).unwrap().is_some());
    assert!(view.next_cell(&mut document, &mut fonts, false).unwrap());
    view.type_text(&mut document, &mut fonts, "!").unwrap();
    assert_eq!(field(&document, "tableData")[0][1], json!("b!"));
    view.press(&mut document, &mut fonts, cell(400.0, 250.0, 1, true)).unwrap();
    assert_eq!(view.cells(&document).unwrap().1, CellRange { top: 0, left: 1, bottom: 2, right: 2 });
    view.format_text(&mut document, &TextChange::Bold(true)).unwrap();
    assert!(view.cell_look(&document).unwrap().bold && view.caret(&document, &mut fonts).unwrap().is_none());
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    assert_eq!(field(&document, "tableData"), json!([["axy", "", ""], ["d", "", ""], ["g", "", ""]]));
    view.undo(&mut document);
    assert!(!view.is_editing() && field(&document, "tableData")[2][2] == json!("i"));
}

#[test]
fn tab_in_the_last_cell_adds_a_row() {
    let mut document = table();
    let (mut view, mut fonts) = (View::new(&document), Fonts::new());
    view.begin_cell(&mut document, &mut fonts, &"t".into(), (2, 2)).unwrap();
    view.next_cell(&mut document, &mut fonts, false).unwrap();
    assert_eq!((field(&document, "tableRows"), view.cells(&document).unwrap().1), (json!(4), CellRange::cell(3, 0)));
    let added = document.add_table(0, 2, 4).unwrap();
    assert_eq!(document.element(0, &added).unwrap().fields.get::<usize>("tableCols"), Some(4));
}
