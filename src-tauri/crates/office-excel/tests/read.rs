mod common;

use common::{Page, Workbook};
use office_excel::{read, ExcelError};
use serde_json::{json, Value as Json};

const FULL: &str = r#"<sheetPr><tabColor theme="4"/></sheetPr><dimension ref="A1:H12"/>
<sheetViews><sheetView showGridLines="0" zoomScale="85" workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15.75"/><cols><col min="1" max="1" width="20.7109375" customWidth="1"/><col min="3" max="4" width="9.140625" hidden="1"/><col min="6" max="6" width="12" style="10"/></cols>
<sheetData><row r="1" ht="30" customHeight="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="9"/><c r="C1" s="9"/></row>
<row r="2" ht="18"><c r="A2" t="s"><v>1</v></c><c r="B2" s="2"><v>1234.5</v></c><c r="C2" s="3"><v>45292</v></c><c r="D2" s="4"><v>-7</v></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="e"><v>#N/A</v></c></row>
<row r="3"><c r="A3"><v>1</v></c><c r="B3"><f>A3*2</f><v>2</v></c><c r="C3" t="str"><f>"x"&amp;A3</f><v>x1</v></c><c r="D3" s="8"><f>A3/2</f><v>0.5</v></c><c r="E3" t="b"><f>A3&gt;0</f><v>1</v></c></row>
<row r="4"><c r="A4"><v>2</v></c><c r="B4"><f t="shared" ref="B4:B6" si="0">A4*$A$3+SUM(A$3:A4)</f><v>5</v></c></row>
<row r="5" hidden="1"><c r="A5"><v>3</v></c><c r="B5"><f t="shared" si="0"/><v>9</v></c></row><row r="6" s="12" customFormat="1"><c r="A6" s="12"><v>4</v></c><c r="B6" s="12"><f t="shared" si="0"/><v>14</v></c><c r="D6" s="12"/></row>
<row r="7"><c r="A7" s="5" t="s"><v>2</v></c><c r="B7" s="7"/><c r="C7" t="inlineStr"><is><t>Trong ô</t></is></c><c r="D7" t="s"><v>3</v></c></row>
<row r="8"><c r="B8" s="6" t="s"><v>4</v></c><c r="C8" s="6"/><c r="D8" s="6"/></row><row r="9"><c r="A9" s="11"><v>45292.5</v></c><c r="B9" s="13" t="s"><v>5</v></c></row></sheetData>
<mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape"/>"#;
const TEXTS: &str = r#"<si><t>BẢNG KÊ</t></si><si><r><t xml:space="preserve">Diện tích </t></r><r><rPr><b/><sz val="12"/><color rgb="FF0000FF"/><rFont val="Times New Roman"/></rPr><t>m2
hai</t></r></si><si><t>00123</t></si><si><t>#N/A</t></si><si><t>Căn giữa</t></si><si><t> cách </t></si>"#;
const NAMES: &str = r#"<definedName name="_xlnm.Print_Area" localSheetId="0">'Tính &amp; kê'!$A$1:$D$9</definedName><definedName name="DonGia">'Tính &amp; kê'!$A$3</definedName><definedName name="ThueSuat" localSheetId="1" hidden="1">0.1</definedName><definedName name="Hong">#REF!</definedName>"#;

fn full() -> Vec<u8> {
    let second = r#"<sheetData><row r="1"><c r="A1"><f>'Tính &amp; kê'!A3+1</f><v>2</v></c></row></sheetData>"#;
    let pages = vec![Page { name: "Tính &amp; kê", state: "visible", body: FULL }, Page { name: "Ẩn", state: "veryHidden", body: second }];
    Workbook { pages, texts: TEXTS, names: NAMES, ..Workbook::of("") }.bytes()
}

fn content(file: &[u8]) -> Json {
    serde_json::from_slice(&read(file, "Bảng kê.xlsx").unwrap()).unwrap()
}

fn sheet(content: &Json, index: usize) -> &Json {
    &content["workbook"]["sheets"][content["workbook"]["sheetOrder"][index].as_str().unwrap()]
}

fn style<'a>(content: &'a Json, cell: &Json) -> &'a Json {
    &content["workbook"]["styles"][cell["s"].as_str().unwrap()]
}

fn refusal(file: &[u8]) -> String {
    match read(file, "Bảng.xlsx") {
        Err(error) => error.to_string(),
        Ok(_) => String::new(),
    }
}

#[test]
fn values_styles_and_lines_match_the_web_reader() {
    let made = content(&full());
    let page = sheet(&made, 0);
    let cells = &page["cellData"];
    assert_eq!(made["workbook"]["name"], "Bảng kê");
    assert_eq!(made["workbook"]["defaultStyle"], json!({ "ff": "Times New Roman", "fs": 12 }));
    assert_eq!((&page["name"], &page["tabColor"], &page["showGridlines"], &page["zoomRatio"]), (&json!("Tính & kê"), &json!("#4F81BD"), &json!(0), &json!(0.85)));
    assert_eq!(page["freeze"], json!({ "xSplit": 1, "ySplit": 2, "startRow": 2, "startColumn": 1 }));
    assert_eq!(page["rowData"]["0"], json!({ "h": 40, "ia": 0 }));
    assert_eq!((&page["rowData"]["1"]["ia"], &page["rowData"]["4"]["hd"]), (&json!(1), &json!(1)));
    assert_eq!(page["columnData"]["2"]["hd"], 1);
    assert_eq!(page["mergeData"][0], json!({ "startRow": 0, "endRow": 0, "startColumn": 0, "endColumn": 2 }));
    assert_eq!(page["mergeData"][1], json!({ "startRow": 7, "endRow": 7, "startColumn": 1, "endColumn": 3 }));
    assert_eq!(style(&made, &cells["0"]["0"])["bd"]["r"], json!({ "s": 8, "cl": { "rgb": "#00B050" } }));
    assert_eq!(style(&made, &cells["1"]["1"])["pd"]["r"], 20);
    assert_eq!(style(&made, &cells["1"]["2"])["n"], json!({ "pattern": "dd/mm/yyyy", "excel": 14 }));
    assert_eq!(cells["1"]["5"], json!({ "v": "#N/A", "t": 1 }));
    assert_eq!(cells["2"]["2"]["f"], "=\"x\"&A3");
    assert_eq!(cells["4"]["1"]["f"], "=A5*$A$3+SUM(A$3:A5)");
    assert_eq!(cells["6"]["0"]["custom"], json!({ "office23Quote": 1 }));
    assert_eq!(cells["6"]["1"]["custom"], json!({ "office23Protection": { "unlocked": 1, "hidden": 1 } }));
    assert_eq!((&cells["6"]["2"]["v"], &cells["6"]["3"]["t"]), (&json!("Trong ô"), &json!(4)));
    assert_eq!(cells["1"]["0"]["p"]["body"]["dataStream"], "Diện tích m2\rhai\r\n");
    assert_eq!(cells["1"]["0"]["p"]["body"]["paragraphs"], json!([{ "startIndex": 12 }, { "startIndex": 16 }]));
    assert_eq!(sheet(&made, 1)["custom"], json!({ "office23VeryHidden": 1 }));
    let names: Json = serde_json::from_str(made["workbook"]["resources"][0]["data"].as_str().unwrap()).unwrap();
    assert_eq!(names["xl-name-1"]["formulaOrRefString"], "'Tính & kê'!$A$3");
    assert_eq!((&names["xl-name-2"]["formulaOrRefString"], &names["xl-name-2"]["hidden"], &names["xl-name-3"]), (&json!("=0.1"), &json!(true), &Json::Null));
}

#[test]
fn parts_this_window_cannot_show_are_refused() {
    let cells = "<sheetData><row r=\"1\"><c r=\"A1\"><v>1</v></c></row></sheetData>";
    for part in [
        "<sheetProtection sheet=\"1\"/>", "<autoFilter/>", "<conditionalFormatting sqref=\"A1\"/>", "<dataValidations count=\"0\"/>", "<drawing r:id=\"rId1\"/>",
        "<legacyDrawing r:id=\"rId1\"/>", "<tableParts count=\"1\"/>", "<extLst/>", "<picture r:id=\"rId1\"/>", "<customSheetViews/>",
    ] {
        assert!(matches!(read(&Workbook::of(&format!("{cells}{part}")).bytes(), "a.xlsx"), Err(ExcelError::NeedsFullEditor(_))), "{part}");
    }
    for cell in [
        "<c r=\"A1\"><f t=\"array\" ref=\"A1:A3\">B1:B3</f><v>1</v></c>", "<c r=\"A1\"><f t=\"dataTable\" ref=\"A1:A3\"/><v>1</v></c>", "<c r=\"A1\" vm=\"1\"><v>1</v></c>", "<c r=\"SH1\"><v>1</v></c>",
        "<c r=\"A1\" t=\"d\"><v>2026-12-26</v></c>",
    ] {
        assert!(refusal(&Workbook::of(&format!("<sheetData><row r=\"1\">{cell}</row></sheetData>")).bytes()).contains("full editor"), "{cell}");
    }
    assert!(refusal(&Workbook::of("<sheetData><row r=\"1\" outlineLevel=\"1\"/></sheetData>").bytes()).contains("outlines"));
    assert!(refusal(&Workbook::of(&format!("{cells}<mergeCells><mergeCell ref=\"A1:B2\"/><mergeCell ref=\"B2:C3\"/></mergeCells>")).bytes()).contains("overlapping"));
    assert!(refusal(&Workbook { properties: "<workbookPr date1904=\"1\"/>", ..Workbook::of(cells) }.bytes()).contains("1904"));
    assert!(read(&Workbook { properties: "<workbookPr/><workbookProtection/>", ..Workbook::of(cells) }.bytes(), "a.xlsx").is_ok());
    assert!(refusal(&Workbook { properties: "<workbookProtection lockStructure=\"1\"/>", ..Workbook::of(cells) }.bytes()).contains("workbookProtection"));
    for part in ["xl/vbaProject.bin", "xl/comments1.xml", "xl/drawings/drawing1.xml", "xl/pivotTables/pivotTable1.xml"] {
        assert!(refusal(&Workbook { extra: vec![(part, "<x/>")], ..Workbook::of(cells) }.bytes()).contains(part));
    }
}

#[test]
fn files_that_are_not_workbooks_say_so() {
    assert!(matches!(read(b"PK", "a.xlsx"), Err(ExcelError::Zip(_))));
    assert!(matches!(read(b"abc", "a.xlsx"), Err(ExcelError::NotExcel)));
    assert!(matches!(read(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0], "a.xlsx"), Err(ExcelError::LegacyFormat)));
    assert!(read(&Workbook::of("<sheetData><row r=\"1\"><c r=\"A1\"><v>1</c></row></sheetData>").bytes(), "a.xlsx").is_err());
}

#[test]
fn page_breaks_tag_every_line_so_they_can_move() {
    let made = content(&Workbook::of("<sheetData><row r=\"1\"><c r=\"A1\"><v>1</v></c></row></sheetData><rowBreaks count=\"1\"><brk id=\"4\" max=\"16383\" man=\"1\"/></rowBreaks>").bytes());
    let page = sheet(&made, 0);
    assert_eq!((page["rowData"].as_object().unwrap().len(), page["columnData"].as_object().unwrap().len()), (1000, 26));
    assert_eq!(page["rowData"]["999"], json!({ "custom": { "office23At": 999 } }));
    assert_eq!(made["sourcePackage"]["tagged"][page["id"].as_str().unwrap()], json!([1000, 26]));
}

#[test]
fn rows_and_columns_without_numbers_follow_each_other() {
    let made = content(&Workbook::of("<sheetData><row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c></row></sheetData>").bytes());
    assert_eq!((&sheet(&made, 0)["cellData"]["0"]["1"]["v"], &sheet(&made, 0)["cellData"]["1"]["0"]["v"]), (&json!(2), &json!(3)));
}

#[test]
fn the_sample_can_be_written_for_the_web_reader() {
    if let Some(path) = std::env::var_os("EXCEL_SAMPLE") {
        std::fs::write(path, full()).unwrap();
    }
}

const LINKED: &str = r#"<sheetData><row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1"><v>5</v></c><c r="C1" t="inlineStr"><is><t>Gọi
điện</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><r><t>Đậm</t></r><r><rPr><b/></rPr><t> rồi</t></r></is></c></row></sheetData><mergeCells><mergeCell ref="A2:B2"/></mergeCells>"#;
const LINK_TARGETS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://a.vn/?x=1&amp;y=2" TargetMode="External"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="tel:0123" TargetMode="External"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="Tep khac.xlsx" TargetMode="External"/></Relationships>"#;

fn linked(links: &str) -> Json {
    content(&Workbook { extra: vec![("xl/worksheets/_rels/sheet1.xml.rels", LINK_TARGETS)], ..Workbook::of(&format!("{LINKED}{links}<pageMargins left=\"0.7\"/>")) }.bytes())
}

fn kept_sheet(content: &Json) -> String {
    use base64::Engine;
    use std::io::Read;
    let packed = base64::engine::general_purpose::STANDARD.decode(content["sourcePackage"]["archive"].as_str().unwrap()).unwrap();
    let mut text = String::new();
    zip::ZipArchive::new(std::io::Cursor::new(packed)).unwrap().by_name("xl/worksheets/sheet1.xml").unwrap().read_to_string(&mut text).unwrap();
    text
}

#[test]
fn links_reach_the_text_of_their_cell() {
    let made = linked(r#"<hyperlinks><hyperlink ref="A1" r:id="rId1" tooltip="Mở"/><hyperlink ref="C1" r:id="rId2"/><hyperlink ref="A2:B2" location="'Tính'!$B$1" display="x"/></hyperlinks>"#);
    let page = sheet(&made, 0);
    let first = &page["cellData"]["0"]["0"]["p"];
    assert_eq!((&first["id"], &first["body"]["dataStream"]), (&json!("xl-link-1-1-text"), &json!("Tổng\r\n")));
    assert_eq!(first["body"]["customRanges"], json!([{ "startIndex": 0, "endIndex": 3, "rangeId": "xl-link-1-1", "rangeType": 0, "properties": { "url": "https://a.vn/?x=1&y=2", "tooltip": "Mở" } }]));
    assert_eq!(first["body"]["textRuns"][0]["ts"]["bl"], 1);
    assert_eq!(page["cellData"]["0"]["2"]["p"]["body"]["paragraphs"], json!([{ "startIndex": 3 }, { "startIndex": 8 }]));
    let rich = &page["cellData"]["1"]["0"]["p"];
    assert_eq!((&rich["id"], rich["body"]["textRuns"].as_array().unwrap().len()), (&json!("xl-rich-A2"), 2));
    assert_eq!(rich["body"]["customRanges"][0]["properties"]["url"], format!("#gid={}&range=B1", page["id"].as_str().unwrap()));
    assert!(!kept_sheet(&made).contains("hyperlink") && kept_sheet(&made).contains("<pageMargins"));
    assert_eq!(made["sourcePackage"]["tagged"][page["id"].as_str().unwrap()], json!([1000, 26]));
}

#[test]
fn links_that_cannot_be_shown_stay_in_the_original() {
    let made = linked(r#"<hyperlinks><hyperlink ref="A1" r:id="rId3"/><hyperlink ref="B1" r:id="rId1"/><hyperlink ref="C1" r:id="rId2"/><hyperlink ref="A9" location="A1"/></hyperlinks>"#);
    let page = sheet(&made, 0);
    assert_eq!((&page["cellData"]["0"]["0"]["p"], &page["cellData"]["0"]["1"]["p"]), (&Json::Null, &Json::Null));
    assert_eq!(page["cellData"]["0"]["2"]["p"]["body"]["customRanges"][0]["rangeId"], "xl-link-1-3");
    let kept = kept_sheet(&made);
    assert!(kept.contains(r#"<hyperlinks><hyperlink ref="A1" r:id="rId3"/><hyperlink ref="B1" r:id="rId1"/><hyperlink ref="A9" location="A1"/></hyperlinks>"#), "{kept}");
}

#[test]
fn a_filter_range_without_criteria_is_kept() {
    let made = content(&Workbook::of(&format!("{LINKED}<autoFilter ref=\"A1:C5000\"><filterColumn colId=\"1\" hiddenButton=\"1\"/></autoFilter>")).bytes());
    let id = sheet(&made, 0)["id"].as_str().unwrap();
    let model = json!({ "ref": { "startRow": 0, "endRow": 999, "startColumn": 0, "endColumn": 2 }, "filterColumns": [] });
    assert_eq!(made["workbook"]["resources"][0]["name"], "SHEET_FILTER_PLUGIN");
    let kept: Json = serde_json::from_str(made["workbook"]["resources"][0]["data"].as_str().unwrap()).unwrap();
    assert_eq!(kept[id], model);
    assert_eq!(made["sourcePackage"]["displayed"]["filters"][id]["model"], model);
    assert_eq!((&made["sourcePackage"]["displayed"]["theme"][0], &made["sourcePackage"]["displayed"]["theme"][4]), (&json!("FFFFFF"), &json!("4F81BD")));
    assert!(kept_sheet(&made).contains("hiddenButton"));
    let filtering = "<autoFilter ref=\"A1:C9\"><filterColumn colId=\"0\"><filters><filter val=\"x\"/></filters></filterColumn></autoFilter>";
    assert!(refusal(&Workbook::of(&format!("{LINKED}{filtering}")).bytes()).contains("hidden by a filter"));
}
