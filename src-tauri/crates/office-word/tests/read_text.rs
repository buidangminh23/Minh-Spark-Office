mod common;

use common::{item, mark, paragraph, styled, text_of, Docx};
use serde_json::json;

const STYLES: &str = concat!(
    r#"<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:sz w:val="26"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="278" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>"#,
    r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>"#,
    r#"<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="both"/></w:pPr><w:rPr><w:b/><w:color w:val="112233"/></w:rPr></w:style>"#,
    r#"<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr><w:i/></w:rPr></w:style>"#,
    r#"<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/></w:rPr></w:style>"#
);
const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme><a:fontScheme name="x"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;

fn numbering(levels: &str) -> String {
    format!(r#"<w:abstractNum w:abstractNumId="0">{levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>"#)
}

fn level(index: u32, format: &str, text: &str) -> String {
    format!(r#"<w:lvl w:ilvl="{index}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/></w:lvl>"#)
}

fn styled_document(body: &str) -> common::Opened {
    Docx::new(body).part("styles", "styles", STYLES).link("rIdTheme", "theme", "theme/theme1.xml", false).raw("word/theme/theme1.xml", THEME.as_bytes()).open()
}

#[test]
fn run_formatting_becomes_marks() {
    let run = r#"<w:rFonts w:ascii="Times New Roman"/><w:b/><w:i/><w:strike/><w:color w:val="FF0000"/><w:sz w:val="36"/><w:highlight w:val="yellow"/><w:u w:val="single"/><w:vertAlign w:val="superscript"/>"#;
    let opened = Docx::new(&styled("", run, "x")).open();
    let text = &opened.blocks()[0]["content"][0];
    assert_eq!(mark(text, "textStyle")["attrs"]["fontSize"], "18pt");
    assert_eq!(mark(text, "textStyle")["attrs"]["fontFamily"], "\"Times New Roman\"");
    assert_eq!(mark(text, "textStyle")["attrs"]["color"].as_str().map(str::to_lowercase).as_deref(), Some("#ff0000"));
    for name in ["bold", "italic", "strike", "underline", "highlight", "superscript"] {
        assert!(mark(text, name).is_object(), "{name} is missing");
    }
}

#[test]
fn styles_inherit_through_their_parents() {
    let opened = styled_document(&styled(r#"<w:pStyle w:val="Child"/>"#, r#"<w:i w:val="0"/>"#, "x"));
    let block = &opened.blocks()[0];
    let text = &block["content"][0];
    assert_eq!(block["attrs"]["textAlign"], "justify");
    assert!(mark(text, "bold").is_object());
    assert!(mark(text, "italic").is_null());
    assert_eq!(mark(text, "textStyle")["attrs"]["color"], "#112233");
}

#[test]
fn document_defaults_and_theme_fonts_reach_the_page() {
    let opened = styled_document(&styled(r#"<w:pStyle w:val="Heading2"/>"#, r#"<w:color w:val="auto" w:themeColor="accent1"/>"#, "x"));
    assert_eq!(opened.page()["fontFamily"], "Verdana");
    assert_eq!(opened.page()["fontSize"], 13);
    assert_eq!(opened.page()["styles"]["normal"]["after"], 8);
    let block = &opened.blocks()[0];
    assert_eq!((&block["type"], &block["attrs"]["level"]), (&json!("heading"), &json!(2)));
    assert_eq!(mark(&block["content"][0], "textStyle")["attrs"]["fontFamily"], "\"Georgia\"");
    assert_eq!(mark(&block["content"][0], "textStyle")["attrs"]["color"].as_str().map(str::to_lowercase).as_deref(), Some("#4472c4"));
}

#[test]
fn paragraph_layout_is_kept() {
    let look = r#"<w:keepNext/><w:pageBreakBefore/><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"/><w:ind w:left="720" w:right="300" w:firstLine="450"/><w:jc w:val="center"/>"#;
    let opened = Docx::new(&styled(look, "", "x")).open();
    assert_eq!(opened.blocks()[0]["attrs"], json!({ "textAlign": "center", "spaceBefore": 6, "spaceAfter": 12, "lineHeight": 1.5, "indent": 1, "indentRight": 20, "firstLine": 30, "keepNext": true, "pageBreakBefore": true }));
}

#[test]
fn lists_nest_and_keep_their_labels() {
    let body = [item(1, 0, "A"), item(1, 1, "a"), item(1, 1, "b"), item(1, 0, "B")].concat();
    let opened = Docx::new(&body).part("numbering", "numbering", &numbering(&(level(0, "upperRoman", "Phần %1") + &level(1, "lowerLetter", "%2)")))).open();
    let list = &opened.blocks()[0];
    assert_eq!(opened.blocks().len(), 1);
    assert_eq!(list["attrs"]["listStyle"], "label:upper-roman:Phần %N");
    assert_eq!(list["content"].as_array().map(Vec::len), Some(2));
    let nested = &list["content"][0]["content"][1];
    assert_eq!((nested["type"].as_str(), nested["content"].as_array().map(Vec::len)), (Some("orderedList"), Some(2)));
}

#[test]
fn a_list_restarts_and_continues_after_a_paragraph() {
    let body = [item(1, 0, "A"), paragraph("x"), item(1, 0, "B"), item(2, 0, "C")].concat();
    let opened = Docx::new(&body).part("numbering", "numbering", &numbering(&level(0, "decimal", "%1."))).open();
    assert_eq!(opened.blocks()[2]["attrs"]["start"], 2);
    assert_eq!(text_of(&opened.blocks()[3]), "C");
    assert!(opened.blocks()[3]["attrs"]["start"].is_null());
}

#[test]
fn bullets_become_bullet_lists() {
    let opened = Docx::new(&item(1, 0, "A")).part("numbering", "numbering", &numbering(&level(0, "bullet", "•"))).open();
    assert_eq!(opened.blocks()[0]["type"], "bulletList");
}

#[test]
fn links_bookmarks_breaks_and_symbols_are_read() {
    let body = concat!(
        r#"<w:p><w:bookmarkStart w:id="1" w:name="here"/><w:bookmarkEnd w:id="1"/><w:hyperlink r:id="web"><w:r><w:t>a</w:t></w:r></w:hyperlink><w:hyperlink w:anchor="here"><w:r><w:t>b</w:t></w:r></w:hyperlink>"#,
        r#"<w:r><w:br/><w:t>c</w:t><w:noBreakHyphen/><w:sym w:font="Wingdings" w:char="F0FC"/></w:r><w:r><w:br w:type="page"/><w:t>d</w:t></w:r></w:p>"#
    );
    let opened = Docx::new(body).link("web", "hyperlink", "https://example.com/", true).open();
    let line = opened.blocks()[0]["content"].as_array().unwrap();
    assert_eq!(line[0], json!({ "type": "bookmark", "attrs": { "name": "here" } }));
    assert_eq!(mark(&line[1], "link")["attrs"]["href"], "https://example.com/");
    assert_eq!(mark(&line[2], "link")["attrs"]["href"], "#bm-here");
    assert_eq!(line[3]["type"], "hardBreak");
    assert_eq!(line[4]["text"], "c\u{2011}✓");
    assert_eq!(opened.blocks()[1]["type"], "pageBreak");
    assert_eq!(text_of(&opened.blocks()[2]), "d");
}

#[test]
fn page_layout_headers_and_numbers_are_read() {
    let section = r#"<w:sectPr><w:headerReference w:type="default" r:id="rIdheader"/><w:footerReference w:type="default" r:id="rIdfooter"/><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="720" w:right="1440" w:bottom="1440" w:left="1800"/><w:pgNumType w:start="5"/><w:cols w:num="2" w:space="720"/></w:sectPr>"#;
    let footer = r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#;
    let opened = Docx::new(&(paragraph("x") + section)).part("header", "hdr", &paragraph("Công ty A")).part("footer", "ftr", footer).open();
    let page = opened.page();
    assert_eq!((&page["size"], &page["orientation"]), (&json!("Letter"), &json!("landscape")));
    assert_eq!(page["margins"], json!({ "top": 48, "right": 96, "bottom": 96, "left": 120 }));
    assert_eq!((&page["header"], &page["pageNumbers"], &page["pageNumberPosition"]), (&json!("Công ty A"), &json!(true), &json!("bottom-center")));
    assert_eq!((&page["pageNumberStart"], &page["columns"], &page["columnGap"]), (&json!(5), &json!(2), &json!(48)));
}

#[test]
fn notes_revisions_and_comments_are_read() {
    let body = concat!(
        r#"<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>a</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:footnoteReference w:id="2"/></w:r>"#,
        r#"<w:ins w:id="5" w:author="An" w:date="2026-01-02T03:04:05Z"><w:r><w:t>b</w:t></w:r></w:ins><w:del w:id="6" w:author="An" w:date="2026-01-02T03:04:05Z"><w:r><w:delText>c</w:delText></w:r></w:del></w:p>"#
    );
    let notes = r#"<w:footnote w:id="-1" w:type="separator"><w:p/></w:footnote><w:footnote w:id="2"><w:p><w:r><w:t>Ghi chú</w:t></w:r></w:p></w:footnote>"#;
    let comments = r#"<w:comment w:id="0" w:author="Bình" w:date="2026-01-02T03:04:05Z"><w:p><w:r><w:t>Xem lại</w:t></w:r></w:p></w:comment>"#;
    let opened = Docx::new(body).part("footnotes", "footnotes", notes).part("comments", "comments", comments).open();
    let line = opened.blocks()[0]["content"].as_array().unwrap();
    let comment = &opened.content["comments"][0];
    assert_eq!((&comment["author"], &comment["text"]), (&json!("Bình"), &json!("Xem lại")));
    assert_eq!(mark(&line[0], "comment")["attrs"]["commentId"], comment["id"]);
    assert_eq!(line[1]["attrs"]["text"], "Ghi chú");
    assert_eq!(mark(&line[2], "insertion")["attrs"]["author"], "An");
    assert_eq!(mark(&line[3], "deletion")["attrs"]["date"], 1_767_323_045_000_i64);
}
