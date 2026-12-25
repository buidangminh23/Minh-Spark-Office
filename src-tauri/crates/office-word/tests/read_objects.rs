mod common;

use base64::Engine;
use common::{mark, paragraph, text_of, Docx};
use office_word::{Notice, WordError};
use serde_json::{json, Value};

const PIXEL: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

fn cell(properties: &str, text: &str) -> String {
    format!("<w:tc><w:tcPr>{properties}</w:tcPr>{}</w:tc>", paragraph(text))
}

fn picture(anchor: bool, target: &str) -> String {
    let (kind, place) = if anchor {
        ("anchor", r#"<wp:positionH relativeFrom="column"><wp:posOffset>95250</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>190500</wp:posOffset></wp:positionV>"#)
    } else {
        ("inline", "")
    };
    let wrap = if anchor { r#"<wp:wrapSquare wrapText="bothSides"/>"# } else { "" };
    format!(r#"<w:p><w:r><w:drawing><wp:{kind} behindDoc="0" relativeHeight="3">{place}<wp:extent cx="952500" cy="476250"/>{wrap}<wp:docPr id="1" name="Ảnh" descr="Mô tả"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip {target}/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:{kind}></w:drawing></w:r></w:p>"#)
}

fn with_picture(body: &str) -> common::Opened {
    let bytes = base64::engine::general_purpose::STANDARD.decode(PIXEL).unwrap();
    Docx::new(body).link("img", "image", "media/a.png", false).link("web", "image", "https://example.com/a.png", true).raw("word/media/a.png", &bytes).open()
}

#[test]
fn tables_keep_merges_widths_and_headers() {
    let rows = [
        format!("<w:tr><w:trPr><w:tblHeader/></w:trPr>{}{}</w:tr>", cell(r#"<w:gridSpan w:val="2"/><w:shd w:val="clear" w:fill="FFEE00"/>"#, "a"), cell(r#"<w:vMerge w:val="restart"/><w:vAlign w:val="center"/>"#, "b")),
        format!("<w:tr>{}{}{}</w:tr>", cell("", "c"), cell("", "d"), cell("<w:vMerge/>", "")),
    ];
    let grid = r#"<w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="3000"/><w:gridCol w:w="1500"/></w:tblGrid>"#;
    let opened = Docx::new(&format!("<w:tbl><w:tblPr/>{grid}{}</w:tbl>", rows.concat())).open();
    let table = &opened.blocks()[0];
    let first = &table["content"][0]["content"];
    assert_eq!(first[0]["type"], "tableHeader");
    assert_eq!((&first[0]["attrs"]["colspan"], &first[0]["attrs"]["colwidth"], &first[0]["attrs"]["backgroundColor"]), (&json!(2), &json!([100, 200]), &json!("#ffee00")));
    assert_eq!((&first[1]["attrs"]["rowspan"], &first[1]["attrs"]["vAlign"]), (&json!(2), &json!("middle")));
    assert_eq!(table["content"][1]["content"].as_array().map(Vec::len), Some(2));
    assert_eq!(text_of(table), "abcd");
}

#[test]
fn pictures_inline_and_floating_are_embedded() {
    let opened = with_picture(&(picture(false, r#"r:embed="img""#) + &picture(true, r#"r:embed="img""#)));
    let inline = &opened.blocks()[0]["content"][0]["attrs"];
    assert_eq!((&inline["width"], &inline["height"], &inline["alt"]), (&json!(100), &json!(50), &json!("Mô tả")));
    assert!(inline["src"].as_str().unwrap().starts_with("data:image/png;base64,iVBOR"));
    let floating = &opened.blocks()[1]["content"][0]["attrs"];
    assert_eq!((&floating["wrap"], &floating["offsetX"], &floating["offsetY"]), (&json!("square"), &json!(10), &json!(20)));
}

#[test]
fn linked_pictures_are_never_fetched() {
    let opened = with_picture(&picture(false, r#"r:link="web""#));
    let source = opened.blocks()[0]["content"][0]["attrs"]["src"].as_str().unwrap().to_owned();
    assert!(source.starts_with("data:image/svg+xml"));
    assert!(opened.notices.contains(&Notice::LinkedPictures));
}

#[test]
fn equations_become_latex() {
    let body = r#"<w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:sSup><m:e><m:r><m:t>b</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:den></m:f></m:oMath></w:p>"#;
    let opened = Docx::new(body).open();
    let equation = &opened.blocks()[0]["content"][0];
    assert_eq!(equation["type"], "equation");
    assert_eq!(equation["attrs"]["latex"].as_str().unwrap().replace(' ', ""), "\\frac{a}{b^{2}}");
}

#[test]
fn text_boxes_keep_their_text() {
    let shape = r#"<wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Trong khung</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>"#;
    let body = format!(r#"<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="K"/><a:graphic><a:graphicData uri="x">{shape}</a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r></w:p>"#);
    let opened = Docx::new(&body).open();
    let found = opened.blocks().iter().find(|block| block["type"] == "textBox").expect("a text box");
    assert_eq!(text_of(found), "Trong khung");
    assert_eq!(found["attrs"]["fill"].as_str().map(str::to_lowercase).as_deref(), Some("#ffff00"));
}

#[test]
fn a_contents_block_stays_live() {
    let body = r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:instrText> TOC \o "1-2" \h </w:instrText></w:r></w:p></w:sdtContent></w:sdt>"#;
    assert_eq!(Docx::new(body).open().blocks()[0]["type"], "tableOfContents");
}

#[test]
fn sections_become_section_breaks() {
    let body = format!(r#"<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>{}<w:sectPr><w:type w:val="oddPage"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#, paragraph("b"));
    let opened = Docx::new(&body).open();
    assert_eq!(opened.blocks()[1], json!({ "type": "pageBreak", "attrs": { "kind": "odd" } }));
}

#[test]
fn old_and_protected_files_give_clear_errors() {
    let compound = |name: &str| {
        let mut bytes = vec![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
        bytes.extend([0; 600]);
        bytes.extend(name.encode_utf16().flat_map(u16::to_le_bytes));
        bytes
    };
    assert!(matches!(office_word::read(&compound("WordDocument")), Err(WordError::LegacyFormat)));
    assert!(matches!(office_word::read(&compound("EncryptedPackage")), Err(WordError::Encrypted)));
    assert!(matches!(office_word::read(b"plain text"), Err(WordError::NotWord)));
}

#[test]
fn hostile_nesting_is_bounded() {
    let deep = |count: usize| format!("{}{}{}", "<w:tbl><w:tr><w:tc>".repeat(count), paragraph("x"), "<w:p/></w:tc></w:tr></w:tbl>".repeat(count));
    let opened = Docx::new(&deep(14)).open();
    assert!(opened.notices.contains(&Notice::DeepTables));
    assert_eq!(text_of(&opened.content["json"]), "x");
    assert!(matches!(office_word::read(&Docx::new(&deep(2000)).bytes()), Err(WordError::TooLarge)));
}

#[test]
fn a_truncated_package_is_an_error_not_a_panic() {
    let bytes = Docx::new(&paragraph("x")).bytes();
    for cut in (0..bytes.len()).step_by(37) {
        assert!(office_word::read(&bytes[..cut]).is_err());
    }
}

#[test]
fn hidden_text_is_left_out() {
    let opened = Docx::new(r#"<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>ẩn</w:t></w:r><w:r><w:t>hiện</w:t></w:r></w:p>"#).open();
    assert_eq!(text_of(&opened.blocks()[0]), "hiện");
    assert_eq!(mark(&opened.blocks()[0]["content"][0], "bold"), &Value::Null);
}
