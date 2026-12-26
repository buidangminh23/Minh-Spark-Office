use crate::*;
use serde_json::{json, Value as Json};

const SAMPLE: &str = r##"{"kind":"sheet","printSettings":{"paper":"A4","future":[1,2.50]},"workbook":{"id":"wb-1","name":"Lương","appVersion":"0.1.0","locale":"viVN","later":{"x":1},"sheetOrder":["s1","s2"],
"styles":{"m":{"n":{"pattern":"#,##0"},"bl":1}},"resources":[{"name":"SHEET_DRAWING_PLUGIN","data":"{\"s1\":{\"data\":{},\"order\":[]}}"},{"name":"SHEET_DEFINED_NAME_PLUGIN","data":"{\"n\":{\"id\":\"n\",\"name\":\"THUE\",\"formulaOrRefString\":\"'Tham số'!$A$1\"}}"}],
"sheets":{"s1":{"id":"s1","name":"Bảng lương","rowCount":50,"columnCount":10,"cellData":{"0":{"0":{"v":"Tên","t":1,"custom":{"k":1}},"1":{"v":"Lương","t":1}},
"1":{"0":{"v":"Nguyễn Văn A","t":1},"1":{"v":1000000,"t":2,"s":"m"},"2":{"f":"=B2*THUE","si":"q","v":100000,"t":2}},"2":{"0":{"v":"Nguyễn Văn B","t":1},"1":{"v":2000000,"t":2,"s":"m"},"2":{"si":"q","v":200000,"t":2}},
"3":{"1":{"f":"=SUM(B2:B3)","v":3000000,"t":2}}},"mergeData":[{"startRow":5,"endRow":6,"startColumn":0,"endColumn":1}],"rowData":{"1":{"h":30,"mystery":true}},"columnData":{},"freeze":{"xSplit":0,"ySplit":1,"startRow":1,"startColumn":-1},"zoomRatio":1.25},
"s2":{"id":"s2","name":"Tham số","cellData":{"0":{"0":{"v":0.1,"t":2}}}}}}}"##;

fn open(json: &str) -> Document {
    match Document::open(json.as_bytes()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("needs the full editor: {missing:?}"),
    }
}

fn blank() -> (Document, SheetId) {
    let document = Document::new("Thử").unwrap();
    let id = document.sheets().next().unwrap().id.clone();
    (document, id)
}

fn filled(cells: &[(&str, &str)]) -> (Document, SheetId) {
    let (mut document, id) = blank();
    for (name, text) in cells {
        let area = Area::parse(name).unwrap();
        document.type_text(&id, area.top, area.left, text).unwrap();
    }
    (document, id)
}

fn shown(document: &Document, id: &SheetId, name: &str) -> String {
    let area = Area::parse(name).unwrap();
    document.shown_at(id, area.top, area.left).text
}

fn formula(document: &Document, id: &SheetId, name: &str) -> String {
    let area = Area::parse(name).unwrap();
    document.editable_at(id, area.top, area.left)
}

#[test]
fn saving_keeps_everything_it_does_not_understand() {
    let document = open(SAMPLE);
    let saved: Json = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    let source: Json = serde_json::from_str(SAMPLE).unwrap();
    assert_eq!(saved["printSettings"], source["printSettings"]);
    assert_eq!(saved["workbook"]["later"], json!({"x": 1}));
    assert_eq!(saved["workbook"]["resources"], source["workbook"]["resources"]);
    let (saved, source) = (&saved["workbook"]["sheets"]["s1"], &source["workbook"]["sheets"]["s1"]);
    for key in ["name", "rowCount", "mergeData", "rowData", "freeze", "zoomRatio"] {
        assert_eq!(saved[key], source[key], "{key}");
    }
    assert_eq!(saved["cellData"]["0"], source["cellData"]["0"]);
    assert_eq!(saved["cellData"]["1"]["1"], source["cellData"]["1"]["1"]);
    assert_eq!(saved["cellData"]["2"]["2"], json!({"f": "=B3*THUE", "v": 200_000, "t": 2}));
}

#[test]
fn typing_recalculates_and_undo_restores() {
    let mut document = open(SAMPLE);
    let id: SheetId = "s1".into();
    document.type_text(&id, 1, 1, "4.000.000").unwrap();
    assert_eq!(shown(&document, &id, "B2"), "4.000.000");
    assert_eq!(shown(&document, &id, "C2"), "400000");
    assert_eq!(shown(&document, &id, "B4"), "6000000");
    assert!(document.is_changed());
    let focus = document.undo().unwrap().unwrap();
    assert_eq!(focus.area, Area::cell(1, 1));
    assert_eq!(shown(&document, &id, "B4"), "3000000");
    document.redo().unwrap();
    assert_eq!(shown(&document, &id, "B4"), "6000000");
}

#[test]
fn unsupported_content_goes_to_the_full_editor() {
    let needs = |json: String| match Document::open(json.as_bytes()).unwrap() {
        Opened::NeedsFullEditor(missing) => missing,
        Opened::Ready(_) => panic!("opened"),
    };
    let drawing = SAMPLE.replace(r#"\"order\":[]"#, r#"\"order\":[\"d1\"]"#);
    assert_eq!(needs(drawing), [Missing::Drawings]);
    let macros = SAMPLE.replacen(r#""kind":"sheet","#, r#""kind":"sheet","macros":[{"id":"m"}],"#, 1);
    assert_eq!(needs(macros), [Missing::Macros]);
    let started = |part: &str| SAMPLE.replacen(r#""kind":"sheet","#, &format!(r#""kind":"sheet",{part},"#), 1);
    assert_eq!(needs(started(r#""excel":{"tables":[{"name":"Bang1","sheetId":"s1","range":"A1:B3"}]}"#)), [Missing::Tables]);
    assert_eq!(needs(SAMPLE.replace(r#""paper":"A4""#, r#""printAreas":{"s1":"A1:B3"}"#)), [Missing::PrintAreas]);
    assert!(matches!(Document::open(started(r#""excel":{"tables":[]}"#).as_bytes()).unwrap(), Opened::Ready(_)));
    let function = SAMPLE.replace("=SUM(B2:B3)", "=BAHTTEXT(B2)");
    assert_eq!(needs(function), [Missing::Functions]);
}

#[test]
fn broken_files_are_errors_not_panics() {
    for json in ["", "{}", "[]", r#"{"kind":"doc"}"#, r#"{"kind":"sheet"}"#, r#"{"kind":"sheet","workbook":{"sheets":{}}}"#, r#"{"kind":"sheet","workbook":{"sheets":{"a":5}}}"#] {
        assert!(Document::open(json.as_bytes()).is_err(), "{json}");
    }
}

#[test]
fn rows_and_columns_move_formulas_and_merges() {
    let mut document = open(SAMPLE);
    let id: SheetId = "s1".into();
    document.restructure(&id, Axis::Rows, 2, 1, true).unwrap();
    assert_eq!(formula(&document, &id, "B5"), "=SUM(B2:B4)");
    assert_eq!(document.sheet(&id).unwrap().merges, [Area::new(6, 0, 7, 1)]);
    document.restructure(&id, Axis::Columns, 0, 1, false).unwrap();
    assert_eq!(formula(&document, &id, "A5"), "=SUM(A2:A4)");
    assert_eq!(shown(&document, &id, "A5"), "3000000");
    document.undo().unwrap();
    document.undo().unwrap();
    assert_eq!(formula(&document, &id, "B4"), "=SUM(B2:B3)");
    assert_eq!(formula(&document, &id, "C3"), "=B3*THUE");
}

#[test]
fn renaming_a_sheet_keeps_formulas_working() {
    let (mut document, first) = filled(&[("A1", "5")]);
    let second = document.add_sheet(&first).unwrap();
    document.type_text(&second, 0, 0, "='Trang tính 1'!A1*2").unwrap();
    assert_eq!(shown(&document, &second, "A1"), "10");
    assert_eq!(document.check_name(Some(&first), "trang tính 2"), Err(NameProblem::Taken));
    assert_eq!(document.check_name(Some(&first), "a/b"), Err(NameProblem::Letters));
    document.rename_sheet(&first, "Gốc 2026").unwrap();
    assert_eq!(formula(&document, &second, "A1"), "='Gốc 2026'!A1*2");
    assert_eq!(shown(&document, &second, "A1"), "10");
    document.delete_sheet(&first).unwrap();
    assert_eq!(shown(&document, &second, "A1"), "#REF!");
    document.undo().unwrap();
    assert_eq!(shown(&document, &second, "A1"), "10");
    assert_eq!(document.sheets().count(), 2);
}

#[test]
fn copy_paste_shifts_and_cut_moves() {
    let (mut document, id) = filled(&[("A1", "1"), ("A2", "2"), ("B1", "=A1*10")]);
    let clip = document.copy(&id, Area::parse("B1").unwrap(), false).unwrap();
    assert_eq!(clip.text, "10");
    document.paste(&clip, &id, Area::parse("B2:B3").unwrap(), Paste::All).unwrap();
    assert_eq!(formula(&document, &id, "B2"), "=A2*10");
    assert_eq!(shown(&document, &id, "B3"), "0");
    document.paste(&clip, &id, Area::parse("D1").unwrap(), Paste::Values).unwrap();
    assert_eq!(formula(&document, &id, "D1"), "10");
    let cut = document.copy(&id, Area::parse("A1:A2").unwrap(), true).unwrap();
    document.paste(&cut, &id, Area::parse("A2").unwrap(), Paste::All).unwrap();
    assert_eq!((shown(&document, &id, "A1"), shown(&document, &id, "A2"), shown(&document, &id, "A3")), (String::new(), "1".into(), "2".into()));
}

#[test]
fn text_tables_paste_with_quotes_and_types() {
    let (mut document, id) = blank();
    let area = document.paste_text(&id, 1, 1, "Tên\tTiền\r\n\"Dòng 1\nDòng 2\"\t1.500.000\r\n").unwrap();
    assert_eq!(area.label(), "B2:C3");
    assert_eq!(shown(&document, &id, "B3"), "Dòng 1\nDòng 2");
    assert_eq!(document.value_at(&id, 2, 2), Value::Number(1_500_000.0));
}

#[test]
fn filling_continues_series_dates_and_formulas() {
    let (mut document, id) = filled(&[("A1", "1"), ("A2", "3"), ("B1", "24/12/2026"), ("C1", "=A1*2"), ("D1", "x")]);
    let fill = |document: &mut Document, from: &str, to: &str| document.fill(&id, Area::parse(from).unwrap(), Area::parse(to).unwrap(), true).unwrap();
    fill(&mut document, "A1:A2", "A1:A4");
    fill(&mut document, "B1", "B1:B3");
    fill(&mut document, "C1", "C1:C4");
    fill(&mut document, "D1", "D1:F1");
    assert_eq!(shown(&document, &id, "A4"), "7");
    assert_eq!(shown(&document, &id, "B3"), "26/12/2026");
    assert_eq!(shown(&document, &id, "C4"), "14");
    assert_eq!(shown(&document, &id, "F1"), "x");
}

#[test]
fn sorting_follows_vietnamese_order() {
    let (mut document, id) = filled(&[("A1", "Ánh"), ("A2", "Ân"), ("A3", "Bình"), ("A4", "An"), ("B1", "1"), ("B4", "4")]);
    document.sort(&id, Area::parse("A1:B5").unwrap(), 0, false).unwrap();
    let names: Vec<String> = ["A1", "A2", "A3", "A4", "A5"].map(|name| shown(&document, &id, name)).to_vec();
    assert_eq!(names, ["An", "Ánh", "Ân", "Bình", ""]);
    assert_eq!(shown(&document, &id, "B1"), "4");
}

#[test]
fn merging_keeps_the_first_value() {
    let (mut document, id) = filled(&[("B1", "Giữ"), ("B2", "Bỏ")]);
    document.merge(&id, Area::parse("A1:B2").unwrap(), true).unwrap();
    assert_eq!(shown(&document, &id, "A1"), "Giữ");
    assert_eq!(shown(&document, &id, "B2"), "");
    document.undo().unwrap();
    assert_eq!(shown(&document, &id, "B2"), "Bỏ");
    assert!(document.sheet(&id).unwrap().merges.is_empty());
}

#[test]
fn styles_are_shared_and_removable() {
    let (mut document, id) = blank();
    let area = Area::parse("A1:B2").unwrap();
    document.restyle(&id, area, |_, _, style| set_flag(style, "bl", true)).unwrap();
    let cell = document.sheet(&id).unwrap().cell(1, 1).unwrap().clone();
    assert!(flag(document.style_of(Some(&cell)), "bl"));
    assert_eq!(document.sheet(&id).unwrap().cell(0, 0).unwrap().style, cell.style);
    document.restyle(&id, area, |_, _, style| set_flag(style, "bl", false)).unwrap();
    assert!(document.sheet(&id).unwrap().cells.is_empty());
}

#[test]
fn dynamic_arrays_spill_into_empty_cells() {
    let (mut document, id) = filled(&[("A1", "2"), ("A2", "1"), ("C1", "=SORT(A1:A2)")]);
    assert_eq!((shown(&document, &id, "C1"), shown(&document, &id, "C2")), ("1".into(), "2".into()));
    assert_eq!(document.spill_areas(&id), [Area::parse("C1:C2").unwrap()]);
    document.type_text(&id, 0, 2, "").unwrap();
    assert_eq!(shown(&document, &id, "C2"), "");
}

#[test]
fn common_functions_exist() {
    let (mut document, id) = filled(&[("A1", "10"), ("A2", "20"), ("A3", "20")]);
    let expected = [("=RANK(A1,A1:A3)", "3"), ("=MODE.SNGL(A1:A3)", "20"), ("=N(A1)", "10"), ("=T(A1)", ""), ("=TEXT(A1,\"0.00\")", "10.00"), ("=XLOOKUP(20,A1:A3,A1:A3)", "20"), ("=IFERROR(1/0,\"lỗi\")", "lỗi"), ("=1/0", "#DIV/0!"), ("=SUMIFS(A1:A3,A1:A3,\">10\")", "40"), ("=VLOOKUP(20,A1:A3,1,FALSE)", "20")];
    let mut wrong = Vec::new();
    for (text, result) in expected {
        document.type_text(&id, 0, 5, text).unwrap();
        let actual = shown(&document, &id, "F1");
        if actual != result {
            wrong.push((text, actual));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

#[test]
#[ignore = "measurement"]
fn large_sheet_timing() {
    let (mut document, id) = blank();
    let table: String = (0..20_000).map(|row| format!("Dòng {row}\t{row}\t=B{0}*2\t=C{0}+B{0}\t{row},5\n", row + 1)).collect();
    let clock = std::time::Instant::now();
    document.paste_text(&id, 0, 0, &table).unwrap();
    println!("paste 100k cells {:?}", clock.elapsed());
    let clock = std::time::Instant::now();
    document.type_text(&id, 0, 1, "7").unwrap();
    println!("one edit {:?}", clock.elapsed());
    let clock = std::time::Instant::now();
    let bytes = document.bytes().unwrap();
    println!("save {} bytes {:?}", bytes.len(), clock.elapsed());
    let clock = std::time::Instant::now();
    assert!(matches!(Document::open(&bytes).unwrap(), Opened::Ready(_)));
    println!("open {:?}", clock.elapsed());
    println!("locales {:?}", ironcalc_base::get_supported_locales());
}

fn picture(document: &Document, view: &mut View, width: u32, height: u32, scale: f32) -> Vec<u8> {
    let mut pixels = vec![0; width as usize * height as usize * 4];
    view.resize(width as f32 / scale, height as f32 / scale);
    let mut fonts = office_paint::Fonts::new();
    let mut surface = office_paint::Surface::new(&mut pixels, width, height, scale * view.zoom());
    view.paint(&mut Painter { document, fonts: &mut fonts, surface: &mut surface });
    pixels
}

#[test]
fn pointing_finds_cells_edges_and_frozen_panes() {
    let document = open(SAMPLE);
    let mut view = View::new(&document, "s1".into()).unwrap();
    picture(&document, &mut view, 600, 400, 1.0);
    assert_eq!(view.hit(5.0, 5.0), Hit::Corner);
    assert_eq!(view.hit(HEADER_WIDTH + 20.0, 5.0), Hit::Column(0));
    assert_eq!(view.hit(HEADER_WIDTH + 87.0, 5.0), Hit::ColumnEdge(0));
    assert_eq!(view.hit(HEADER_WIDTH + 100.0, HEADER_HEIGHT + 30.0), Hit::Cell(1, 1));
    view.scroll_by(0.0, 54.0);
    assert_eq!(view.hit(HEADER_WIDTH + 100.0, HEADER_HEIGHT + 10.0), Hit::Cell(0, 1));
    assert_eq!(view.hit(HEADER_WIDTH + 100.0, HEADER_HEIGHT + 30.0), Hit::Cell(3, 1));
    view.set_zoom(2.0);
    assert_eq!(view.hit((HEADER_WIDTH + 100.0) * 2.0, (HEADER_HEIGHT + 10.0) * 2.0), Hit::Cell(0, 1));
}

#[test]
fn arrows_skip_hidden_rows_and_jump_to_edges() {
    let (mut document, id) = filled(&[("A1", "1"), ("A2", "2"), ("A3", "3"), ("A6", "6")]);
    document.set_lines_hidden(&id, Axis::Rows, [3], true).unwrap();
    let mut view = View::new(&document, id).unwrap();
    view.resize(500.0, 300.0);
    view.step(&document, Move::DownEdge, false);
    assert_eq!(view.picked.active, (2, 0));
    view.step(&document, Move::Down, false);
    assert_eq!(view.picked.active, (4, 0));
    view.step(&document, Move::DownEdge, false);
    assert_eq!(view.picked.active, (5, 0));
    view.step(&document, Move::Right, true);
    view.step(&document, Move::Up, true);
    assert_eq!(view.picked.area.label(), "A5:B6");
    view.step(&document, Move::SheetEnd, false);
    assert_eq!(view.picked.active, (5, 0));
    view.step(&document, Move::DownEdge, false);
    assert_eq!(view.picked.active, (999, 0));
}

#[test]
fn painting_draws_text_fills_and_selection() {
    let mut document = open(SAMPLE);
    let id: SheetId = "s1".into();
    document.restyle(&id, Area::parse("D1").unwrap(), |_, _, style| drop(style.insert("bg".into(), json!({"rgb": "#ff0000"})))).unwrap();
    let mut view = View::new(&document, id).unwrap();
    let pixels = picture(&document, &mut view, 600, 300, 1.0);
    let at = |x: usize, y: usize| &pixels[(y * 600 + x) * 4..][..3];
    assert_eq!(at(46 + 88 * 3 + 40, 22 + 12), [255, 0, 0]);
    let dark = pixels.chunks(4).filter(|pixel| pixel[0] < 90 && pixel[1] < 90 && pixel[2] < 90).count();
    assert!(dark > 300, "{dark}");
}

#[test]
#[ignore = "measurement"]
fn painting_speed() {
    let (mut document, id) = blank();
    let table: String = (0..300).map(|row| (0..26).map(|column| format!("Ô {row}.{column}")).collect::<Vec<_>>().join("\t") + "\n").collect();
    document.paste_text(&id, 0, 0, &table).unwrap();
    let mut view = View::new(&document, id).unwrap();
    let mut pixels = vec![0; 2880 * 1600 * 4];
    view.resize(1440.0, 800.0);
    let mut fonts = office_paint::Fonts::new();
    for frame in 0..6 {
        view.scroll_by(0.0, 100.0);
        let clock = std::time::Instant::now();
        let mut surface = office_paint::Surface::new(&mut pixels, 2880, 1600, 2.0);
        view.paint(&mut Painter { document: &document, fonts: &mut fonts, surface: &mut surface });
        println!("frame {frame} {:?}", clock.elapsed());
    }
}

#[test]
fn a_default_style_lies_under_every_cell_and_the_sheet_wins_over_the_workbook() {
    let sheet = |default: &str| format!(r#"{{"name":"A","rowCount":9,"columnCount":9,{default}"cellData":{{"0":{{"0":{{"v":1,"t":2,"s":"s1"}}}}}}}}"#);
    let source = format!(r#"{{"kind":"sheet","workbook":{{"id":"w","defaultStyle":{{"ff":"Arial","fs":13}},"styles":{{"s1":{{"fs":20}}}},"sheetOrder":["a","b"],"sheets":{{"a":{},"b":{}}}}}}}"#, sheet(""), sheet(r#""defaultStyle":{"ff":"Calibri","bl":1},"#));
    let Opened::Ready(document) = Document::open(source.as_bytes()).unwrap() else { panic!("the workbook needs the full editor") };
    let look = |sheet: &str, row: u32| {
        let style = document.shown_style(sheet, row, 0);
        (style["ff"].clone(), style.get("fs").cloned(), flag(Some(&style), "bl"))
    };
    assert_eq!(look("a", 0), (json!("Arial"), Some(json!(20)), false));
    assert_eq!(look("a", 5), (json!("Arial"), Some(json!(13)), false));
    assert_eq!(look("b", 5), (json!("Calibri"), None, true));
}

#[test]
fn escaped_letters_of_a_number_format_are_shown_without_the_slash() {
    let shown = |number: f64| crate::format::show(&Value::Number(number), Some(r#"#,##0.0\ "m";\(#,##0.0\)"#), true).text;
    assert_eq!((shown(1200.0), shown(-1200.0)), ("1.200,0 m".to_owned(), "(1.200,0)".to_owned()));
}
