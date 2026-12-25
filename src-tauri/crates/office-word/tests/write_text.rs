mod common;
mod schema;

use common::{mark, opened, text_of};
use schema::{faults, parts, tree, Tag};
use serde_json::{json, Value};

fn document(content: Value, page: Value) -> Vec<u8> {
    serde_json::to_vec(&json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": page })).expect("the content serialises")
}

fn written(content: Value, page: Value) -> Vec<u8> {
    let bytes = office_word::write(&document(content, page), "Báo cáo", None).expect("the document writes");
    assert_eq!(faults(&bytes), Vec::<String>::new());
    bytes
}

fn body(bytes: &[u8]) -> Tag {
    tree(&parts(bytes)["word/document.xml"])
}

fn text(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

fn line(own: &str) -> Value {
    json!({ "type": "paragraph", "content": [text(own)] })
}

fn list(kind: &str, attrs: Value, items: Vec<Value>) -> Value {
    json!({ "type": kind, "attrs": attrs, "content": items })
}

fn item(content: Vec<Value>) -> Value {
    json!({ "type": "listItem", "content": content })
}

#[test]
fn keeps_run_and_paragraph_formatting() {
    let marks = json!([{ "type": "bold" }, { "type": "italic" }, { "type": "underline" }, { "type": "strike" }, { "type": "superscript" }, { "type": "highlight", "attrs": { "color": "#ffff00" } }, { "type": "textStyle", "attrs": { "fontFamily": "\"Georgia\"", "fontSize": "18pt", "color": "#ff0000" } }]);
    let look = json!({ "textAlign": "justify", "indent": 1, "firstLine": 48, "spaceBefore": 6, "spaceAfter": 12, "lineHeight": 1.5, "keepNext": true, "pageBreakBefore": true, "shading": "#eeeeee", "borderSides": "box", "borderColor": "#0000ff", "borderWidth": 2 });
    let bytes = written(json!([{ "type": "paragraph", "attrs": look, "content": [{ "type": "text", "text": "Đậm  và\tnghiêng <&>", "marks": marks }] }]), json!({}));
    let back = opened(&bytes);
    let paragraph = &back.blocks()[0];
    for name in ["textAlign", "indent", "firstLine", "spaceBefore", "spaceAfter", "lineHeight", "keepNext", "pageBreakBefore", "shading", "borderSides", "borderColor", "borderWidth"] {
        assert_eq!(paragraph["attrs"][name], look[name], "{name}");
    }
    let run = &paragraph["content"][0];
    assert!(text_of(run).starts_with("Đậm  và"));
    for name in ["bold", "italic", "underline", "strike", "superscript"] {
        assert_eq!(mark(run, name)["type"], name);
    }
    assert_eq!(mark(run, "highlight")["attrs"]["color"], "#ffff00");
    assert_eq!(mark(run, "textStyle")["attrs"]["fontSize"], "18pt");
    assert_eq!(mark(run, "textStyle")["attrs"]["color"], "#ff0000");
}

#[test]
fn writes_headings_with_real_styles_and_numbers() {
    let heading = |level: i64, label: &str, own: &str| json!({ "type": "heading", "attrs": { "level": level, "numberLabel": label }, "content": [text(own)] });
    let content = json!([heading(1, "Chương I.", "Một"), heading(2, "I.1.", "Hai"), heading(2, "I.2.", "Ba"), heading(1, "Chương II.", "Bốn"), heading(2, "II.1.", "Năm"), heading(1, "§", "Sáu")]);
    let bytes = written(content, json!({ "styles": { "h1": { "size": 20, "color": "#112233" } } }));
    let back = opened(&bytes);
    let labels: Vec<&str> = back.blocks().iter().map(|block| block["attrs"]["numberLabel"].as_str().unwrap_or("")).collect();
    assert_eq!(labels, ["Chương I.", "I.1.", "I.2.", "Chương II.", "II.1.", "§"]);
    assert_eq!(back.blocks()[1]["attrs"]["level"], 2);
    assert_eq!(back.page()["styles"]["h1"]["color"], "#112233");
    let styles = tree(&parts(&bytes)["word/styles.xml"]);
    let heading = styles.all("w:style").into_iter().find(|style| style.get("w:styleId") == "Heading1").expect("the heading style").clone();
    assert_eq!(heading.all("w:sz")[0].get("w:val"), "40");
}

#[test]
fn round_trips_lists() {
    let nested = list("orderedList", json!({ "listStyle": "lower-alpha", "start": 1 }), vec![item(vec![line("a")]), item(vec![line("b")])]);
    let content = json!([
        list("bulletList", json!({}), vec![item(vec![line("một")]), item(vec![line("hai"), list("bulletList", json!({}), vec![item(vec![line("sâu")])])])]),
        list("orderedList", json!({ "start": 1 }), vec![item(vec![line("một"), nested]), item(vec![line("hai")])]),
        line("giữa"),
        list("orderedList", json!({ "start": 5, "listStyle": "upper-roman" }), vec![item(vec![line("năm")])])
    ]);
    let back = opened(&written(content, json!({})));
    let kinds: Vec<&str> = back.blocks().iter().map(|block| block["type"].as_str().expect("a kind")).collect();
    assert_eq!(kinds, ["bulletList", "orderedList", "paragraph", "orderedList"]);
    let ordered = &back.blocks()[1];
    assert_eq!(ordered["content"].as_array().map(Vec::len), Some(2));
    assert_eq!(ordered["content"][0]["content"][1]["attrs"]["listStyle"], "lower-alpha");
    assert_eq!(back.blocks()[3]["attrs"]["start"], 5);
    assert_eq!(back.blocks()[3]["attrs"]["listStyle"], "upper-roman");
}

#[test]
fn round_trips_tables() {
    let cell = |attrs: Value, own: &str| json!({ "type": "tableCell", "attrs": attrs, "content": [line(own)] });
    let rows = json!([
        { "type": "tableRow", "attrs": { "repeatHeader": true, "rowHeight": 40 }, "content": [{ "type": "tableHeader", "attrs": { "colspan": 2, "colwidth": [100, 150] }, "content": [line("Đầu")] }, { "type": "tableHeader", "attrs": { "colwidth": [200] }, "content": [line("C")] }] },
        { "type": "tableRow", "content": [cell(json!({ "rowspan": 2, "colwidth": [100], "vAlign": "middle", "backgroundColor": "#ffeeaa" }), "gộp"), cell(json!({ "colwidth": [150] }), "x"), cell(json!({ "colwidth": [200], "cellBorders": "none" }), "y")] },
        { "type": "tableRow", "content": [cell(json!({ "colwidth": [150] }), "z"), cell(json!({ "colwidth": [200] }), "t")] }
    ]);
    let back = opened(&written(json!([{ "type": "table", "attrs": { "tableWidth": 70, "tableAlign": "center", "cellPadding": 10 }, "content": rows }]), json!({})));
    let table = &back.blocks()[0];
    assert_eq!(table["attrs"]["tableWidth"], 70);
    assert_eq!(table["attrs"]["tableAlign"], "center");
    assert_eq!(table["attrs"]["cellPadding"], 10);
    let head = &table["content"][0];
    assert_eq!(head["attrs"]["rowHeight"], 40);
    assert_eq!(head["content"][0]["type"], "tableHeader");
    assert_eq!(head["content"][0]["attrs"]["colspan"], 2);
    let joined = &table["content"][1]["content"][0]["attrs"];
    assert_eq!((&joined["rowspan"], &joined["vAlign"], &joined["backgroundColor"]), (&json!(2), &json!("middle"), &json!("#ffeeaa")));
    assert_eq!(table["content"][1]["content"][1]["attrs"]["colwidth"], json!([150]));
    assert_eq!(table["content"][1]["content"][2]["attrs"]["cellBorders"], "none");
    assert_eq!(table["content"][2]["content"].as_array().map(Vec::len), Some(2));
}

#[test]
fn round_trips_page_setup_headers_and_numbers() {
    let page = json!({
        "size": "A5", "orientation": "landscape", "margins": { "top": 60, "right": 70, "bottom": 80, "left": 90 }, "header": "Trái\tGiữa\tPhải", "footer": "Chân trang", "pageNumbers": true, "pageNumberFormat": "plain", "pageNumberPosition": "bottom-right",
        "differentFirstPage": true, "headerFirst": "Trang đầu", "differentOddEven": true, "headerEven": "Trang chẵn", "pageNumberStart": 3, "fontFamily": "Times New Roman", "fontSize": 13, "gutter": 20, "pageColor": "#fff8e1",
        "properties": { "author": "Nguyễn Văn A", "subject": "Mẫu", "keywords": "a, b" }
    });
    let back = opened(&written(json!([line("x")]), page.clone()));
    for name in ["size", "orientation", "margins", "header", "footer", "pageNumbers", "pageNumberFormat", "pageNumberPosition", "differentFirstPage", "headerFirst", "differentOddEven", "headerEven", "pageNumberStart", "fontFamily", "fontSize", "gutter", "pageColor", "properties"] {
        assert_eq!(back.page()[name], page[name], "{name}");
    }
}

#[test]
fn writes_pictures_and_links() {
    let pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    let link = |target: &str, own: &str| json!({ "type": "text", "text": own, "marks": [{ "type": "link", "attrs": { "href": target } }] });
    let content = json!([
        { "type": "paragraph", "content": [link("https://example.com/a?b=1&c=2", "web"), link("#bm-muc", "trong"), { "type": "bookmark", "attrs": { "name": "muc" } }, link("javascript:alert(1)", "xấu")] },
        { "type": "paragraph", "content": [{ "type": "image", "attrs": { "src": pixel, "width": 120, "height": 80, "alt": "Ảnh", "wrap": "square", "align": "left", "offsetX": 10, "offsetY": 5 } }, text("chữ")] },
        { "type": "image", "attrs": { "src": pixel, "width": "50%" } }
    ]);
    let bytes = written(content, json!({}));
    assert_eq!(parts(&bytes).keys().filter(|name| name.starts_with("word/media/")).count(), 1);
    let back = opened(&bytes);
    let links = back.blocks()[0]["content"].as_array().expect("inline content");
    assert_eq!(mark(&links[0], "link")["attrs"]["href"], "https://example.com/a?b=1&c=2");
    assert_eq!(mark(&links[1], "link")["attrs"]["href"], "#bm-muc");
    assert!(!links.iter().any(|node| node.to_string().contains("javascript")));
    let picture = &back.blocks()[1]["content"][0];
    assert_eq!((&picture["attrs"]["width"], &picture["attrs"]["wrap"], &picture["attrs"]["offsetX"]), (&json!(120), &json!("square"), &json!(10)));
    assert_eq!(picture["attrs"]["src"], pixel);
}

#[test]
fn flattens_blocks_word_does_not_have() {
    let content = json!([
        { "type": "codeBlock", "content": [text("a\n\nb")] },
        { "type": "horizontalRule" },
        { "type": "taskList", "content": [{ "type": "taskItem", "attrs": { "checked": true }, "content": [line("xong")] }] },
        { "type": "blockquote", "content": [line("trích")] },
        { "type": "videoEmbed", "attrs": { "url": "https://example.com/v" } },
        { "type": "fileObject", "attrs": { "name": "a.zip" } },
        { "type": "esignField", "attrs": { "kind": "date", "signer": "Nguyễn Văn A" } },
        { "type": "paragraph", "content": [{ "type": "mergeField", "attrs": { "name": "ho_ten" } }] },
        { "type": "paragraph", "attrs": {}, "content": [{ "type": "text", "text": "ẩn" }] }
    ]);
    let back = opened(&written(content, json!({})));
    let texts: Vec<String> = back.blocks().iter().map(text_of).collect();
    assert_eq!(&texts[..3], ["a", " ", "b"]);
    assert!(texts.iter().any(|own| own == "☑ xong"));
    assert!(texts.iter().any(|own| own == "Video: https://example.com/v"));
    assert!(texts.iter().any(|own| own == "[Tệp đính kèm: a.zip]"));
    assert!(texts.iter().any(|own| own == "[Ngày ký: Nguyễn Văn A]"));
    assert!(back.blocks().iter().any(|block| block["type"] == "blockquote"));
}

#[test]
fn an_empty_document_still_opens() {
    let bytes = written(json!([]), json!({}));
    assert_eq!(body(&bytes).all("w:p").len(), 1);
    assert!(office_word::write(b"not json", "x", None).is_err());
}
