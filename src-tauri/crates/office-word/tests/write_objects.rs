mod common;
mod schema;

use common::{mark, opened, text_of};
use schema::{faults, parts, tree, Tag};
use serde_json::{json, Value};

fn save(document: Value) -> Vec<u8> {
    let bytes = office_word::write(&serde_json::to_vec(&document).expect("the content serialises"), "Báo cáo", None).expect("the document writes");
    assert_eq!(faults(&bytes), Vec::<String>::new());
    bytes
}

fn written(content: Value, page: Value) -> Vec<u8> {
    save(json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": page }))
}

fn part(bytes: &[u8], name: &str) -> Tag {
    tree(&parts(bytes)[name])
}

fn text(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

fn line(own: &str) -> Value {
    json!({ "type": "paragraph", "content": [text(own)] })
}

fn said(tag: &Tag) -> String {
    tag.all("w:t").into_iter().map(|own| own.text.as_str()).collect()
}

#[test]
fn writes_real_footnotes_and_endnotes() {
    let note = |kind: &str, own: &str| json!({ "type": "footnote", "attrs": { "text": own, "kind": kind } });
    let bytes = written(json!([{ "type": "paragraph", "content": [text("a"), note("foot", "Chú thích chân"), text("b"), note("end", "Chú thích cuối")] }]), json!({ "footnoteFormat": "lower-roman", "footnoteStart": 3, "footnoteRestart": "page" }));
    assert_eq!(part(&bytes, "word/footnotes.xml").all("w:footnote").len(), 3);
    assert_eq!(part(&bytes, "word/document.xml").all("w:footnotePr")[0].all("w:numFmt")[0].get("w:val"), "lowerRoman");
    let back = opened(&bytes);
    let notes: Vec<&Value> = back.blocks()[0]["content"].as_array().expect("inline content").iter().filter(|node| node["type"] == "footnote").collect();
    assert_eq!((&notes[0]["attrs"]["text"], &notes[1]["attrs"]["text"], &notes[1]["attrs"]["kind"]), (&json!("Chú thích chân"), &json!("Chú thích cuối"), &json!("end")));
}

#[test]
fn writes_a_table_of_contents_word_can_update() {
    let heading = |level: i64, own: &str| json!({ "type": "heading", "attrs": { "level": level }, "content": [text(own)] });
    let content = json!([{ "type": "tableOfContents", "attrs": { "levels": 2, "titleText": "Nội dung" } }, heading(1, "Một"), heading(2, "Hai"), heading(3, "Ba")]);
    let bytes = written(content, json!({}));
    let body = part(&bytes, "word/document.xml");
    let list = body.all("w:sdt")[0];
    assert_eq!(list.all("w:docPartGallery")[0].get("w:val"), "Table of Contents");
    assert!(list.all("w:instrText")[0].text.contains("TOC \\o \"1-2\""));
    let anchors: Vec<&str> = list.all("w:hyperlink").iter().map(|link| link.get("w:anchor")).collect();
    let marks: Vec<&str> = body.all("w:bookmarkStart").iter().map(|mark| mark.get("w:name")).collect();
    assert_eq!(anchors.len(), 2);
    assert!(anchors.iter().all(|anchor| marks.contains(anchor)));
    let back = opened(&bytes);
    assert_eq!(back.blocks()[0]["type"], "tableOfContents");
    assert_eq!((&back.blocks()[0]["attrs"]["levels"], &back.blocks()[0]["attrs"]["titleText"]), (&json!(2), &json!("Nội dung")));
}

#[test]
fn writes_columns_and_section_breaks() {
    let content = json!([line("đầu"), { "type": "columnSection", "attrs": { "count": 3 }, "content": [line("cột")] }, line("sau"), { "type": "pageBreak", "attrs": { "kind": "odd" } }, line("cuối"), { "type": "pageBreak" }, line("hết")]);
    let bytes = written(content, json!({ "columnGap": 30, "columnLine": true }));
    let sections: Vec<Tag> = part(&bytes, "word/document.xml").all("w:sectPr").into_iter().cloned().collect();
    let kinds: Vec<&str> = sections.iter().map(|own| own.child("w:type").expect("a kind").get("w:val")).collect();
    assert_eq!(kinds, ["nextPage", "continuous", "continuous", "oddPage"]);
    let columns = sections[1].child("w:cols").expect("the columns");
    assert_eq!((columns.get("w:num"), columns.get("w:space"), columns.get("w:sep")), ("3", "450", "1"));
    let back = opened(&bytes);
    let breaks: Vec<&str> = back.blocks().iter().filter(|block| block["type"] == "pageBreak").map(|block| block["attrs"]["kind"].as_str().unwrap_or("page")).collect();
    assert_eq!(breaks, ["odd", "page"]);
}

#[test]
fn writes_equations_as_office_math() {
    let equation = |latex: &str| json!({ "type": "equation", "attrs": { "latex": latex, "display": true, "numbered": true, "boxed": true, "color": "#aa0000" } });
    let bytes = written(json!([{ "type": "paragraph", "content": [text("x "), { "type": "equation", "attrs": { "latex": "\\frac{a}{b}+x_1^2" } }] }, equation("\\sum_{i=1}^{n} i"), { "type": "equation", "attrs": { "latex": "\\sqrt{x}", "display": true } }]), json!({}));
    let body = part(&bytes, "word/document.xml");
    assert_eq!((body.all("m:f").len(), body.all("m:nary").len(), body.all("m:rad").len(), body.all("m:oMathPara").len()), (1, 1, 1, 1));
    assert!(said(&body).contains("(1)"));
    let back = opened(&bytes);
    let latex = back.blocks()[0]["content"][1]["attrs"]["latex"].as_str().expect("the formula").replace(' ', "");
    assert_eq!(latex, "\\frac{a}{b}+x_{1}^{2}");
}

#[test]
fn broken_formulas_stay_bounded() {
    let deep = format!("{}x{}", "\\sqrt{".repeat(500), "}".repeat(500));
    for latex in ["x^2^3", "^", "_{", "\\frac{", "}}}", "\\left(", "\\begin{matrix}a&b\\\\", "\\", "a_b_c^d^e", deep.as_str()] {
        written(json!([{ "type": "equation", "attrs": { "latex": latex, "display": true } }]), json!({}));
    }
}

#[test]
fn keeps_tracked_changes() {
    let stamp = json!({ "author": "Nguyễn Văn A", "date": 1_700_000_000_000_i64 });
    let marked = |kind: &str, own: &str| json!({ "type": "text", "text": own, "marks": [{ "type": kind, "attrs": stamp }] });
    let content = json!([{ "type": "paragraph", "attrs": { "deletedBreak": stamp.to_string() }, "content": [text("giữ "), marked("insertion", "thêm"), marked("deletion", "bỏ")] }, line("sau")]);
    let bytes = written(content, json!({}));
    let body = part(&bytes, "word/document.xml");
    assert_eq!((body.all("w:delText").len(), body.all("w:ins").len(), body.all("w:del").len()), (1, 1, 2));
    let back = opened(&bytes);
    let runs = back.blocks()[0]["content"].as_array().expect("inline content");
    assert_eq!(mark(&runs[1], "insertion")["attrs"]["author"], "Nguyễn Văn A");
    assert_eq!(mark(&runs[2], "deletion")["attrs"]["date"], 1_700_000_000_000_i64);
}

#[test]
fn keeps_comments_and_replies() {
    let noted = |own: &str| json!({ "type": "text", "text": own, "marks": [{ "type": "comment", "attrs": { "commentId": "c1" } }] });
    let comments = json!([
        { "id": "c1", "author": "Trần Thị B", "text": "Xem lại\nđoạn này", "createdAt": 1_700_000_000_000_i64, "resolved": true, "replies": [{ "id": "r1", "author": "Nguyễn Văn A", "text": "Đã sửa", "createdAt": 1_700_000_100_000_i64 }] },
        { "id": "c2", "author": "X", "text": "không có chỗ", "createdAt": 1 }
    ]);
    let content = json!([{ "type": "paragraph", "content": [text("a "), noted("b")] }, { "type": "paragraph", "content": [noted("c"), text(" d")] }]);
    let bytes = save(json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": {}, "comments": comments }));
    let body = part(&bytes, "word/document.xml");
    assert_eq!((body.all("w:commentRangeStart").len(), body.all("w:commentRangeEnd").len(), body.all("w:commentReference").len()), (2, 2, 2));
    let back = opened(&bytes);
    let read = back.content["comments"].as_array().expect("the comments");
    assert_eq!(read.len(), 1);
    assert_eq!((&read[0]["text"], &read[0]["resolved"], &read[0]["author"]), (&json!("Xem lại\nđoạn này"), &json!(true), &json!("Trần Thị B")));
    assert_eq!(read[0]["replies"][0]["text"], "Đã sửa");
}

#[test]
fn writes_watermarks_borders_and_line_numbers() {
    let page = json!({
        "watermark": "BẢN NHÁP", "watermarkOptions": { "kind": "text", "color": "#cc0000", "size": 80, "layout": "diagonal", "opacity": 0.3, "font": "Times New Roman" }, "pageBorder": "double", "pageBorderColor": "#123456", "pageBorderWidth": 2,
        "lineNumbers": true, "lineNumberMode": "page", "lineNumberStep": 5, "verticalAlign": "center", "mirrorMargins": true, "hyphenate": true, "differentFirstPage": true
    });
    let bytes = written(json!([line("x")]), page.clone());
    let headers: Vec<String> = parts(&bytes).keys().filter(|name| name.starts_with("word/header")).cloned().collect();
    assert_eq!(headers.len(), 2);
    assert!(headers.iter().all(|name| part(&bytes, name).all("v:textpath").len() == 2));
    let back = opened(&bytes);
    for name in ["watermark", "pageBorder", "pageBorderColor", "pageBorderWidth", "lineNumbers", "lineNumberMode", "lineNumberStep", "verticalAlign", "mirrorMargins", "hyphenate"] {
        assert_eq!(back.page()[name], page[name], "{name}");
    }
    assert_eq!(back.page()["watermarkOptions"]["color"], "#cc0000");
    assert_eq!(back.page()["watermarkOptions"]["layout"], "diagonal");
}

#[test]
fn page_numbers_read_back_in_every_format() {
    for format in ["plain", "roman", "page", "dash", "page-of"] {
        for footer in ["", "Chân\tGiữa\tPhải"] {
            let page = json!({ "footer": footer, "pageNumbers": true, "pageNumberFormat": format, "pageNumberPosition": "bottom-right" });
            let back = opened(&written(json!([line("x")]), page));
            assert_eq!((&back.page()["pageNumberFormat"], &back.page()["footer"], &back.page()["pageNumberPosition"]), (&json!(format), &json!(footer), &json!("bottom-right")));
        }
    }
}

#[test]
fn round_trips_shapes_and_vector_pictures() {
    let tag = |name: &str, attrs: Value, children: Value| json!({ "name": name, "attrs": attrs, "children": children, "text": "" });
    let look = tag("spPr", json!({}), json!([tag("a:prstGeom", json!({ "prst": "star5" }), json!([]))]));
    let own = json!({ "width": 120, "height": 60, "tree": tag("wsp", json!({ "member": "1" }), json!([look])), "place": { "attach": "next", "offsetX": 12, "offsetY": 8, "zIndex": 2, "wrap": "front" }, "name": "Sao", "alt": "Ngôi sao" });
    let shape = json!({ "type": "textBox", "attrs": { "wordShape": own.to_string() }, "content": [line("trong hình")] });
    let vector = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2240%22%20height%3D%2220%22%2F%3E";
    let bytes = written(json!([shape, line("sau"), { "type": "paragraph", "content": [{ "type": "image", "attrs": { "src": vector, "width": 40 } }] }]), json!({}));
    let back = opened(&bytes);
    let read = &back.blocks()[0];
    assert_eq!(read["type"], "textBox");
    assert_eq!(text_of(read), "trong hình");
    let known: Value = serde_json::from_str(read["attrs"]["wordShape"].as_str().expect("the shape")).expect("the shape parses");
    assert_eq!((&known["width"], &known["name"], &known["place"]["offsetX"]), (&json!(120), &json!("Sao"), &json!(12)));
    let source = back.blocks()[2]["content"][0]["attrs"]["src"].as_str().expect("the picture").to_owned();
    assert!(source.starts_with("data:image/svg+xml"));
}

#[test]
fn flattens_lists_of_references() {
    let sources = json!([{ "id": "s1", "type": "book", "authors": "Nguyễn Văn A; Smith, John", "title": "Sách", "year": "2020", "publisher": "NXB" }]);
    let content = json!([
        { "type": "paragraph", "content": [{ "type": "citation", "attrs": { "sourceId": "s1" } }, { "type": "citation", "attrs": { "sourceId": "không" } }, { "type": "indexEntry", "attrs": { "term": "Thép: tròn" } }, { "type": "authorityEntry", "attrs": { "text": "Luật Xây dựng", "category": "Luật" } }] },
        { "type": "bibliography" }, { "type": "docIndex" }, { "type": "authorityList" }
    ]);
    let back = opened(&written(content, json!({ "sources": sources, "citationStyle": "apa" })));
    let texts: Vec<String> = back.blocks().iter().map(text_of).collect();
    assert_eq!(texts[0], "(Nguyễn Văn A & Smith, 2020)[?]");
    assert!(texts.contains(&"TÀI LIỆU THAM KHẢO".to_owned()));
    assert!(texts.contains(&"Nguyễn Văn A; Smith, John (2020). Sách. NXB.".to_owned()));
    assert!(["Thép", "tròn", "Luật", "Luật Xây dựng"].iter().all(|own| texts.iter().any(|text| text == own)));
}

#[test]
fn writes_fields_and_cross_references() {
    let field = |kind: &str| json!({ "type": "docField", "attrs": { "kind": kind, "format": "short" } });
    let content = json!([{ "type": "paragraph", "content": [text("Mục A"), { "type": "bookmark", "attrs": { "name": "a" } }] }, { "type": "paragraph", "content": [field("page"), field("date"), { "type": "crossRef", "attrs": { "target": "a", "show": "page" } }, { "type": "crossRef", "attrs": { "target": "a" } }] }]);
    let body = part(&written(content, json!({})), "word/document.xml");
    let codes: Vec<String> = body.all("w:instrText").iter().map(|code| code.text.trim().to_owned()).collect();
    assert_eq!(codes, ["PAGE", "DATE \\@ \"dd/MM/yyyy\"", "PAGEREF a \\h"]);
    assert!(said(&body).ends_with("Mục A"));
}
