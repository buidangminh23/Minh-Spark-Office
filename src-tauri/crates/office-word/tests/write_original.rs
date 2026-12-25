mod common;
mod schema;

use common::{item, mark, opened, paragraph, styled, text_of, Docx};
use schema::{faults, parts, tree, Tag};
use serde_json::{json, Value};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const CUSTOM: &[u8] = b"<own xmlns=\"urn:sample\"><kept>1</kept></own>";
const THEME: &[u8] = b"<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"Mau\"/>";
const STYLES: &str = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Goc"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Dau1"><w:name w:val="heading 1"/><w:basedOn w:val="Goc"/><w:rPr><w:sz w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Rieng"><w:name w:val="Kiểu riêng"/></w:style>"#;
const NUMBERS: &str = r#"<w:abstractNum w:abstractNumId="4"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="4"/></w:num>"#;
const MARGINS: &str = r#"<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="300" w:footer="310" w:gutter="0"/>"#;
const NOTES: &str = r#"<w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>Chú thích một</w:t></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:t>Chú thích hai</w:t></w:r></w:p></w:footnote>"#;

fn noted(text: &str, id: u32) -> String {
    format!(r#"<w:p><w:r><w:t>{text}</w:t></w:r><w:r><w:footnoteReference w:id="{id}"/></w:r></w:p>"#)
}

fn commented(text: &str, id: u32) -> String {
    format!(r#"<w:p><w:commentRangeStart w:id="{id}"/><w:r><w:t>{text}</w:t></w:r><w:commentRangeEnd w:id="{id}"/><w:r><w:commentReference w:id="{id}"/></w:r></w:p>"#)
}

fn remark(id: u32, text: &str) -> String {
    format!(r#"<w:comment w:id="{id}" w:author="Nguyễn Văn A" w:date="2026-01-02T03:04:05Z"><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:comment>"#)
}

fn sample(body: &str) -> Vec<u8> {
    let section = format!(r#"<w:sectPr w:rsidR="00AB12CD">{MARGINS}<w:docGrid w:linePitch="360"/></w:sectPr>"#);
    let file = Docx::new(&format!("{body}{section}")).part("styles", "styles", STYLES).part("numbering", "numbering", NUMBERS);
    let file = file.part("settings", "settings", r#"<w:zoom w:percent="90"/><w:defaultTabStop w:val="567"/>"#).raw("customXml/item1.xml", CUSTOM).raw("word/theme/theme1.xml", THEME);
    file.link("rTheme", "theme", "theme/theme1.xml", false).link("rOwn", "customXml", "../customXml/item1.xml", false).bytes()
}

fn revised(original: &[u8], change: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut content = opened(original).content;
    change(&mut content);
    let bytes = serde_json::to_vec(&content).expect("the content serialises");
    let out = office_word::write(&bytes, "Báo cáo", Some(original)).expect("the document writes");
    let before = faults(original);
    assert_eq!(faults(&out).into_iter().filter(|fault| !before.contains(fault)).collect::<Vec<_>>(), Vec::<String>::new());
    out
}

fn blocks(content: &mut Value) -> &mut Vec<Value> {
    content["json"]["content"].as_array_mut().expect("the document has blocks")
}

fn line(own: &str) -> Value {
    json!({ "type": "paragraph", "content": [{ "type": "text", "text": own }] })
}

fn story(bytes: &[u8]) -> String {
    String::from_utf8(parts(bytes)["word/document.xml"].clone()).expect("the part is UTF-8")
}

fn body(bytes: &[u8]) -> Tag {
    tree(&parts(bytes)["word/document.xml"])
}

fn words(bytes: &[u8]) -> Vec<String> {
    opened(bytes).blocks().iter().map(text_of).collect()
}

fn strict(bytes: &[u8]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, part) in parts(bytes) {
        zip.start_file(name, SimpleFileOptions::default()).expect("a part starts");
        let part = String::from_utf8(part).expect("the part is UTF-8").replace("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main");
        zip.write_all(part.as_bytes()).expect("a part is written");
    }
    zip.finish().expect("the package closes").into_inner()
}

#[test]
fn returns_the_same_bytes_when_nothing_changed() {
    let original = sample(&[paragraph("Một"), item(7, 0, "Hai")].concat());
    assert_eq!(revised(&original, |_| {}), original);
}

#[test]
fn keeps_every_part_the_edit_does_not_touch() {
    let original = sample(&[paragraph("Mở đầu"), paragraph("Kết thúc")].concat());
    let out = revised(&original, |content| blocks(content)[0]["content"][0]["text"] = "Mở đầu mới".into());
    let (before, after) = (parts(&original), parts(&out));
    for name in ["customXml/item1.xml", "word/theme/theme1.xml", "word/styles.xml", "word/settings.xml", "word/numbering.xml", "_rels/.rels"] {
        assert_eq!(before[name], after[name], "{name}");
    }
    assert_eq!(words(&out), ["Mở đầu mới", "Kết thúc"]);
}

#[test]
fn keeps_what_the_editor_cannot_show_in_an_edited_paragraph() {
    let look = r#"<w:pStyle w:val="Rieng"/><w:widowControl w:val="0"/><w:jc w:val="center"/><w:textAlignment w:val="top"/>"#;
    let original = sample(&format!(r#"{}<w:p w:rsidR="00AA11BB"><w:pPr><w:snapToGrid w:val="0"/></w:pPr><w:r><w:rPr><w:kern w:val="28"/></w:rPr><w:t>Nguyên vẹn</w:t></w:r></w:p>"#, styled(look, "", "Căn giữa")));
    let out = revised(&original, |content| {
        let first = &mut blocks(content)[0];
        first["content"][0]["text"] = "Căn phải".into();
        first["attrs"]["textAlign"] = "right".into();
    });
    let story = story(&out);
    assert!(story.contains(&look.replace("center", "right")), "{story}");
    assert!(story.contains(r#"<w:p w:rsidR="00AA11BB"><w:pPr><w:snapToGrid w:val="0"/></w:pPr><w:r><w:rPr><w:kern w:val="28"/></w:rPr>"#), "{story}");
    assert!(story.contains(r#"<w:sectPr w:rsidR="00AB12CD">"#) && story.contains(r#"<w:docGrid w:linePitch="360"/>"#), "{story}");
}

#[test]
fn edits_a_list_item_without_renumbering_the_list() {
    let original = sample(&[item(7, 0, "Một"), item(7, 0, "Hai"), item(7, 0, "Ba")].concat());
    let out = revised(&original, |content| blocks(content)[0]["content"][1]["content"][0]["content"][0]["text"] = "Hai sửa".into());
    let ids: Vec<String> = body(&out).all("w:numId").iter().map(|id| id.get("w:val").to_owned()).collect();
    assert_eq!(ids, ["7", "7", "7"]);
    assert_eq!(parts(&original)["word/numbering.xml"], parts(&out)["word/numbering.xml"]);
}

#[test]
fn adds_a_new_list_beside_the_known_numbering() {
    let original = sample(&item(7, 0, "Một"));
    let out = revised(&original, |content| blocks(content).extend([line("Giữa"), json!({ "type": "bulletList", "content": [{ "type": "listItem", "content": [line("Chấm")] }] })]));
    let numbering = tree(&parts(&out)["word/numbering.xml"]);
    let ids: Vec<&str> = numbering.all("w:num").iter().map(|own| own.get("w:numId")).collect();
    assert_eq!((ids[0], ids.len()), ("7", 2));
    assert_eq!(opened(&out).blocks()[2]["type"], "bulletList");
}

#[test]
fn edits_a_table_cell_in_place() {
    let cell = |text: &str| format!(r#"<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:noWrap/></w:tcPr>{}</w:tc>"#, paragraph(text));
    let table = format!(r#"<w:tbl><w:tblPr><w:tblStyle w:val="Rieng"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>{}{}</w:tr></w:tbl>"#, cell("A"), cell("B"));
    let original = sample(&[table, paragraph("Sau")].concat());
    let out = revised(&original, |content| blocks(content)[0]["content"][0]["content"][1]["content"][0]["content"][0]["text"] = "B sửa".into());
    let body = body(&out);
    assert_eq!((body.all("w:noWrap").len(), body.all("w:tblStyle")[0].get("w:val")), (2, "Rieng"));
    assert_eq!(words(&out), ["AB sửa", "Sau"]);
}

#[test]
fn reuses_the_styles_of_the_file() {
    let original = sample(&[styled(r#"<w:pStyle w:val="Dau1"/>"#, "", "Đề mục"), paragraph("Nội dung")].concat());
    let out = revised(&original, |content| {
        let heading = json!({ "type": "heading", "attrs": { "level": 1 }, "content": [{ "type": "text", "text": "Đề mục mới" }] });
        blocks(content).push(heading);
    });
    let body = body(&out);
    assert!(body.all("w:pStyle").iter().all(|style| style.get("w:val") == "Dau1"));
    assert_eq!(parts(&original)["word/styles.xml"], parts(&out)["word/styles.xml"]);
}

#[test]
fn adds_and_drops_footnotes() {
    let file = Docx::new(&[noted("Một", 1), noted("Hai", 2)].concat()).part("footnotes", "footnotes", NOTES);
    let original = file.bytes();
    let out = revised(&original, |content| {
        blocks(content).remove(1);
        let note = json!({ "type": "footnote", "attrs": { "text": "Chú thích mới", "kind": "foot" } });
        blocks(content).push(json!({ "type": "paragraph", "content": [{ "type": "text", "text": "Ba" }, note] }));
    });
    let notes = tree(&parts(&out)["word/footnotes.xml"]);
    let ids: Vec<&str> = notes.all("w:footnote").iter().map(|own| own.get("w:id")).collect();
    assert_eq!(ids, ["-1", "1", "3"]);
    let shown = opened(&out);
    assert_eq!(shown.blocks()[1]["content"][1]["attrs"]["text"], "Chú thích mới");
}

#[test]
fn removes_one_comment_and_keeps_the_other() {
    let file = Docx::new(&[commented("Một", 3), commented("Hai", 5)].concat()).part("comments", "comments", &[remark(3, "Bỏ"), remark(5, "Giữ")].concat());
    let original = file.bytes();
    let out = revised(&original, |content| {
        content["comments"].as_array_mut().expect("comments").remove(0);
        blocks(content)[0]["content"][0]["marks"] = json!([]);
    });
    let body = body(&out);
    let ids = |name: &str| body.all(name).iter().map(|own| own.get("w:id").to_owned()).collect::<Vec<_>>();
    assert_eq!((ids("w:commentRangeStart"), ids("w:commentRangeEnd"), ids("w:commentReference")), (vec!["5".to_owned()], vec!["5".to_owned()], vec!["5".to_owned()]));
    let shown = opened(&out);
    assert_eq!(shown.content["comments"].as_array().map(Vec::len), Some(1));
    assert!(mark(&shown.blocks()[1]["content"][0], "comment").is_object());
}

#[test]
fn adds_a_section_break_and_keeps_the_page_look() {
    let original = sample(&[paragraph("Trước"), paragraph("Sau")].concat());
    let out = revised(&original, |content| blocks(content).insert(1, json!({ "type": "pageBreak", "attrs": { "kind": "next" } })));
    let body = body(&out);
    let edges: Vec<&str> = body.all("w:pgMar").iter().map(|own| own.get("w:header")).collect();
    assert_eq!(edges, ["300", "300"]);
    assert_eq!(opened(&out).blocks()[1]["attrs"]["kind"], "next");
}

#[test]
fn changes_only_the_page_settings_that_differ() {
    let original = sample(&paragraph("Nội dung"));
    let out = revised(&original, |content| {
        content["page"]["margins"]["left"] = 48.into();
        content["page"]["header"] = "Đầu trang".into();
        content["page"]["pageColor"] = "#ffeecc".into();
    });
    let body = body(&out);
    let margins = body.all("w:pgMar")[0];
    assert_eq!((margins.get("w:left"), margins.get("w:header"), margins.get("w:footer")), ("720", "300", "310"));
    assert_eq!(body.all("w:docGrid").len(), 1);
    let shown = opened(&out);
    assert_eq!((&shown.page()["header"], &shown.page()["pageColor"]), (&json!("Đầu trang"), &json!("#ffeecc")));
    assert!(String::from_utf8_lossy(&parts(&out)["word/settings.xml"]).contains(r#"<w:defaultTabStop w:val="567"/>"#));
}

#[test]
fn writes_a_fresh_file_when_the_original_cannot_guide_it() {
    let content = serde_json::to_vec(&json!({ "kind": "doc", "json": { "type": "doc", "content": [line("Một")] }, "page": {} })).expect("the content serialises");
    let strict = strict(&sample(&paragraph("Cũ")));
    assert_eq!(words(&strict), ["Cũ"]);
    for original in [b"not a package".to_vec(), Vec::new(), strict] {
        let out = office_word::write(&content, "Báo cáo", Some(&original)).expect("the document writes");
        assert_eq!((words(&out), faults(&out)), (vec!["Một".to_owned()], Vec::new()));
    }
}
