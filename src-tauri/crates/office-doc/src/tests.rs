use crate::page_tests::sheet;
use crate::*;
use serde_json::{json, Value};

pub fn sample() -> Vec<u8> {
    let text = |words: &str| json!({"type": "text", "text": words});
    let paragraph = |words: &str| json!({"type": "paragraph", "attrs": {"textAlign": null, "futureAttr": {"deep": [1, 2.50, "x"]}}, "content": [text(words)]});
    let cell = |kind: &str, words: &str| json!({"type": kind, "attrs": {"colspan": 1, "rowspan": 1, "colwidth": [120], "unknown": true}, "content": [paragraph(words)]});
    let nested = json!({"type": "orderedList", "attrs": {"start": 3, "type": null}, "content": [{"type": "listItem", "content": [paragraph("sâu")]}]});
    let file = json!({
        "kind": "doc", "zFuture": {"b": 1, "a": 2},
        "json": {"type": "doc", "docAttr": 7, "content": [
            {"type": "heading", "attrs": {"level": 1, "id": "abc"}, "content": [text("Báo cáo tháng")]},
            {"type": "paragraph", "zKey": "kept", "content": [text("Tiếng "), {"type": "text", "marks": [{"type": "bold"}, {"type": "textStyle", "attrs": {"color": "#ff0000", "fontSize": "18pt", "odd": "1"}}], "text": "Việt"}, {"type": "hardBreak"}, {"type": "text", "marks": [{"type": "link", "attrs": {"href": "https://example.com", "class": null}}], "text": "liên kết"}]},
            {"type": "bulletList", "content": [{"type": "listItem", "content": [paragraph("một"), nested]}, {"type": "listItem", "content": [paragraph("hai")]}]},
            {"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": true}, "content": [paragraph("xong")]}, {"type": "taskItem", "attrs": {"checked": false}, "content": [paragraph("chưa")]}]},
            {"type": "blockquote", "content": [paragraph("trích"), paragraph("dẫn")]},
            {"type": "horizontalRule"},
            {"type": "table", "attrs": {"tableStyle": "blue"}, "content": [
                {"type": "tableRow", "content": [cell("tableHeader", "A"), cell("tableHeader", "B")]},
                {"type": "tableRow", "attrs": {"rowHeight": 40}, "content": [cell("tableCell", "một ô"), cell("tableCell", "ô hai")]}]},
            {"type": "pageBreak"},
            {"type": "codeBlock", "attrs": {"language": null}, "content": [text("let a = 1;\nlet b = 2;")]},
            {"type": "paragraph"}
        ]},
        "page": {"size": "A4", "orientation": "portrait", "margins": {"top": 96, "right": 96, "bottom": 96, "left": 96}, "header": "Trái\tGiữa\tPhải", "footer": "", "pageNumbers": true, "later": [null]}
    });
    serde_json::to_vec(&file).unwrap()
}

pub fn ready(bytes: &[u8]) -> Document {
    match Document::open(bytes).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

pub fn doc(content: Value) -> Document {
    ready(json!({"kind": "doc", "json": {"type": "doc", "content": content}, "page": {"size": "A4", "margins": {"top": 96, "right": 96, "bottom": 96, "left": 96}, "pageNumbers": true}}).to_string().as_bytes())
}

pub fn paragraphs(lines: &[&str]) -> Document {
    doc(lines.iter().map(|line| if line.is_empty() { json!({"type": "paragraph"}) } else { json!({"type": "paragraph", "content": [{"type": "text", "text": line}]}) }).collect())
}

pub fn place(document: &mut Document, path: &[usize], offset: usize) {
    document.select(Selection::caret(Position::new(path.to_vec(), offset)));
}

pub fn select(document: &mut Document, from: (&[usize], usize), to: (&[usize], usize)) {
    document.select(Selection { anchor: Position::new(from.0.to_vec(), from.1), head: Position::new(to.0.to_vec(), to.1) });
}

pub fn outline(node: &Node) -> String {
    let inner = node.children().iter().map(|child| outline(child)).collect::<Vec<_>>().join(" ");
    match node.inline() {
        Some(inline) => format!("{}:{}", node.kind.name(), inline.text),
        None => format!("{}[{inner}]", node.kind.name()),
    }
}

pub fn shape(document: &Document) -> String {
    document.blocks().iter().map(|node| outline(node)).collect::<Vec<_>>().join(" ")
}

fn missing(content: Value, page: Value) -> Vec<Missing> {
    match Document::open(json!({"kind": "doc", "json": {"type": "doc", "content": content}, "page": page}).to_string().as_bytes()).unwrap() {
        Opened::Ready(_) => Vec::new(),
        Opened::NeedsFullEditor(missing) => missing,
    }
}

pub fn undone(document: &mut Document, before: &[u8]) {
    while document.undo() {}
    assert_eq!(String::from_utf8(document.bytes().unwrap()).unwrap(), std::str::from_utf8(before).unwrap());
}

#[test]
fn unknown_fields_survive_a_round_trip() {
    let bytes = sample();
    assert_eq!(serde_json::from_slice::<Value>(&ready(&bytes).bytes().unwrap()).unwrap(), serde_json::from_slice::<Value>(&bytes).unwrap());
}

#[test]
fn key_order_and_number_text_are_kept() {
    let bytes = br##"{"page":{"z":1.50,"size":"A5","a":[]},"json":{"note":0,"type":"doc","content":[{"type":"paragraph","attrs":{"z":1e3,"a":2.0},"content":[{"type":"text","text":"a\u00e1\"b"}],"zz":null}]},"kind":"doc","last":-0.0}"##;
    let written = ready(bytes).bytes().unwrap();
    assert_eq!(String::from_utf8(written).unwrap(), std::str::from_utf8(bytes).unwrap().replace("\\u00e1", "á"));
}

#[test]
fn editing_one_block_leaves_the_rest_alone() {
    let bytes = sample();
    let mut document = ready(&bytes);
    place(&mut document, &[1], 0);
    document.type_text("X");
    let mut expected: Value = serde_json::from_slice(&bytes).unwrap();
    expected["json"]["content"][1]["content"][0]["text"] = "XTiếng ".into();
    assert_eq!(serde_json::from_slice::<Value>(&document.bytes().unwrap()).unwrap(), expected);
}

#[test]
fn a_new_document_is_the_one_the_web_makes() {
    let expected = r#"{"kind":"doc","json":{"type":"doc","content":[{"type":"paragraph"}]},"page":{"size":"A4","orientation":"portrait","margins":{"top":96,"right":96,"bottom":96,"left":96},"header":"","footer":"","pageNumbers":true}}"#;
    let document = Document::new().unwrap();
    assert_eq!(document.bytes().unwrap(), expected.as_bytes());
    assert!(!document.is_changed());
}

#[test]
fn unsupported_content_asks_for_the_full_editor() {
    let paragraph = json!([{"type": "paragraph"}]);
    assert!(missing(paragraph.clone(), json!({})).is_empty());
    assert_eq!(missing(paragraph.clone(), json!({"trackLock": "x"})), []);
    assert_eq!(missing(json!([{"type": "paragraph", "content": [{"type": "text", "text": "a", "marks": [{"type": "insertion"}]}]}]), json!({})), []);
    assert!(!missing(json!([{"type": "somethingNew"}]), json!({})).is_empty());
    assert!(!missing(json!([{"type": "bulletList", "content": [{"type": "paragraph"}]}]), json!({})).is_empty());
    assert_eq!(missing(json!([{"type": "heading", "attrs": {"level": 1, "numberLabel": "1.", "numberSlot": null}}]), json!({})), []);
    assert!(missing(json!([{"type": "heading", "attrs": {"level": 1, "numberLabel": null, "numberSlot": null}}]), json!({})).is_empty());
    assert_eq!(shape(&ready(br#"{"kind":"doc","json":"<p>a</p>"}"#)), "paragraph:a");
    assert!(Document::open(br#"{"kind":"sheet"}"#).is_err());
    assert!(Document::open(b"not json").is_err());
}

#[test]
fn typing_groups_into_one_step() {
    let mut document = paragraphs(&["abc"]);
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 3);
    for letter in ["T", "i", "ế", "n", "g"] {
        document.type_text(letter);
    }
    assert_eq!(shape(&document), "paragraph:abcTiếng");
    assert!(document.undo() && !document.can_undo());
    assert_eq!(document.bytes().unwrap(), before);
    assert_eq!(document.selection().head.offset, 3);
    assert!(document.redo());
    assert_eq!(shape(&document), "paragraph:abcTiếng");
}

#[test]
fn moving_the_caret_starts_a_new_step() {
    let mut document = paragraphs(&["abc"]);
    document.type_text("1");
    place(&mut document, &[0], 4);
    document.type_text("2");
    assert!(document.undo());
    assert_eq!(shape(&document), "paragraph:1abc");
}

#[test]
fn letters_retyped_by_a_vietnamese_keyboard_stay_in_one_step() {
    let mut document = paragraphs(&["Xin "]);
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 4);
    for letter in ["c", "h", "a"] {
        document.type_text(letter);
    }
    document.backspace(Unit::Letter);
    document.type_text("à");
    document.type_text("o");
    assert_eq!(shape(&document), "paragraph:Xin chào");
    assert!(document.undo() && !document.can_undo());
    assert_eq!(document.bytes().unwrap(), before);
}

#[test]
fn code_blocks_hold_only_plain_text() {
    let mut document = ready(&sample());
    place(&mut document, &[8], 3);
    document.insert_image("data:image/png;base64,AAAA", "", None);
    assert!(shape(&document).contains("codeBlock:let paragraph:\u{fffc} codeBlock: a = 1;"), "{}", shape(&document));
    let mut document = ready(&sample());
    select(&mut document, (&[1], 0), (&[8], 3));
    document.delete_selection();
    let json: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert_eq!(json["json"]["content"][1]["content"], json!([{"type": "text", "text": " a = 1;"}, {"type": "hardBreak"}, {"type": "text", "text": "let b = 2;"}]));
}

#[test]
fn saved_state_follows_revisions() {
    let mut document = paragraphs(&["a"]);
    document.type_text("b");
    let revision = document.revision();
    document.type_text("c");
    document.mark_saved(revision);
    assert!(document.is_changed());
    document.mark_saved(document.revision());
    assert!(!document.is_changed());
    document.mark_unsaved();
    assert!(document.is_changed());
}

#[test]
fn combining_letters_are_deleted_whole() {
    let mut document = paragraphs(&[""]);
    document.type_text("e");
    document.type_text("\u{302}");
    document.type_text("\u{301}");
    assert_eq!(document.selection().head.offset, 5);
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:");
}

#[test]
fn enter_splits_and_backspace_joins() {
    let mut document = paragraphs(&["một hai"]);
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 5);
    document.enter();
    assert_eq!(shape(&document), "paragraph:một paragraph: hai");
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:một hai");
    assert_eq!(document.selection().head, Position::new(vec![0], 5));
    undone(&mut document, &before);
}

#[test]
fn enter_after_a_heading_starts_a_paragraph() {
    let mut document = doc(json!([{"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Tên"}]}]));
    place(&mut document, &[0], 4);
    document.enter();
    assert_eq!(shape(&document), "heading:Tên paragraph:");
    place(&mut document, &[0], 1);
    document.enter();
    assert_eq!(shape(&document), "heading:T heading:ên paragraph:");
}

#[test]
fn lists_split_lift_sink_and_toggle() {
    let mut document = paragraphs(&["a", "b", "c"]);
    let before = document.bytes().unwrap();
    select(&mut document, (&[0], 0), (&[1], 1));
    document.toggle_list(ListKind::Bullet);
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a] listItem[paragraph:b]] paragraph:c");
    place(&mut document, &[0, 1, 0], 1);
    document.tab();
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a bulletList[listItem[paragraph:b]]]] paragraph:c");
    document.enter();
    document.type_text("x");
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a bulletList[listItem[paragraph:b] listItem[paragraph:x]]]] paragraph:c");
    document.back_tab();
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a bulletList[listItem[paragraph:b]]] listItem[paragraph:x]] paragraph:c");
    document.enter();
    document.enter();
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a bulletList[listItem[paragraph:b]]] listItem[paragraph:x]] paragraph: paragraph:c");
    undone(&mut document, &before);
}

#[test]
fn a_list_changes_kind_and_joins_its_neighbours() {
    let mut document = paragraphs(&["a", "b", "c"]);
    for index in [0, 1] {
        place(&mut document, &[index], 0);
        document.toggle_list(ListKind::Bullet);
    }
    assert_eq!(shape(&document), "bulletList[listItem[paragraph:a] listItem[paragraph:b]] paragraph:c");
    document.select_all();
    document.toggle_list(ListKind::Task);
    assert_eq!(shape(&document), "taskList[taskItem[paragraph:a] taskItem[paragraph:b] taskItem[paragraph:c]]");
    document.toggle_task(&[0, 1]);
    assert!(document.blocks()[0].children()[1].flag("checked"));
    document.toggle_list(ListKind::Task);
    assert_eq!(shape(&document), "paragraph:a paragraph:b paragraph:c");
}

#[test]
fn backspace_at_the_start_of_an_item_leaves_the_list() {
    let mut document = doc(json!([{"type": "bulletList", "content": [{"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a"}]}]}]}]));
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:a");
}

#[test]
fn quotes_wrap_and_unwrap() {
    let mut document = paragraphs(&["a", "b"]);
    document.select_all();
    document.toggle_quote();
    assert_eq!(shape(&document), "blockquote[paragraph:a paragraph:b]");
    place(&mut document, &[0, 1], 1);
    document.enter();
    document.enter();
    assert_eq!(shape(&document), "blockquote[paragraph:a paragraph:b] paragraph:");
}

#[test]
fn deleting_across_blocks_merges_the_ends() {
    let bytes = sample();
    let mut document = ready(&bytes);
    let before = document.bytes().unwrap();
    select(&mut document, (&[0], 4), (&[2, 1, 0], 1));
    document.delete_selection();
    assert!(shape(&document).starts_with("heading:Báoai "), "{}", shape(&document));
    undone(&mut document, &before);
    select(&mut document, (&[2, 0, 0], 1), (&[6, 1, 1, 0], 2));
    document.delete_selection();
    assert!(document.bytes().is_ok());
    undone(&mut document, &before);
}

#[test]
fn tables_gain_and_lose_lines() {
    let mut document = paragraphs(&["a"]);
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 1);
    document.insert_table(2, 2);
    assert_eq!(document.selection().head, Position::new(vec![1, 0, 0, 0], 0));
    document.type_text("1");
    document.tab();
    document.type_text("2");
    document.add_column(false);
    document.type_text("!");
    document.add_row(true);
    assert_eq!(shape(&document), "paragraph:a table[tableRow[tableHeader[paragraph:1] tableHeader[paragraph:] tableHeader[paragraph:2!]] tableRow[tableCell[paragraph:] tableCell[paragraph:] tableCell[paragraph:]] tableRow[tableCell[paragraph:] tableCell[paragraph:] tableCell[paragraph:]]] paragraph:");
    document.delete_column();
    document.delete_row();
    assert_eq!(shape(&document), "paragraph:a table[tableRow[tableCell[paragraph:] tableCell[paragraph:]] tableRow[tableCell[paragraph:] tableCell[paragraph:]]] paragraph:");
    place(&mut document, &[1, 1, 1, 0], 0);
    document.tab();
    assert_eq!(document.selection().head.path, [1, 2, 0, 0]);
    document.delete_table();
    assert_eq!(shape(&document), "paragraph:a paragraph:");
    undone(&mut document, &before);
}

fn merged_table() -> Document {
    let cell = |words: &str, columns: usize, rows: usize| json!({"type": "tableCell", "attrs": {"colspan": columns, "rowspan": rows, "colwidth": null}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": words}]}]});
    doc(json!([{"type": "table", "content": [
        {"type": "tableRow", "content": [cell("a", 1, 2), cell("b", 2, 1)]},
        {"type": "tableRow", "content": [cell("c", 1, 1), cell("d", 1, 1)]}]}]))
}

#[test]
fn merged_cells_stretch_and_shrink() {
    let mut document = merged_table();
    place(&mut document, &[0, 1, 0, 0], 0);
    document.add_column(true);
    assert_eq!(document.blocks()[0].children()[0].children()[1].number("colspan"), Some(3.0));
    document.delete_column();
    assert_eq!(document.blocks()[0].children()[0].children()[1].number("colspan"), Some(2.0));
    let mut document = merged_table();
    place(&mut document, &[0, 0, 0, 0], 0);
    document.delete_row();
    assert_eq!(shape(&document), "table[tableRow[tableCell[paragraph:a] tableCell[paragraph:c] tableCell[paragraph:d]]]");
}

#[test]
fn marks_apply_to_a_selection_or_to_the_next_text() {
    let mut document = paragraphs(&["abcd"]);
    let before = document.bytes().unwrap();
    select(&mut document, (&[0], 1), (&[0], 3));
    document.toggle(MarkKind::Bold);
    assert!(document.format().unwrap().has(MarkKind::Bold));
    let json: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert_eq!(json["json"]["content"][0]["content"], json!([{"type": "text", "text": "a"}, {"type": "text", "marks": [{"type": "bold"}], "text": "bc"}, {"type": "text", "text": "d"}]));
    document.toggle(MarkKind::Bold);
    assert_eq!(document.bytes().unwrap(), before);
    place(&mut document, &[0], 4);
    document.toggle(MarkKind::Italic);
    document.set_font_size(Some(18.0));
    document.type_text("e");
    document.type_text("f");
    let json: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert_eq!(json["json"]["content"][0]["content"][1], json!({"type": "text", "marks": [{"type": "textStyle", "attrs": {"fontSize": "18pt"}}, {"type": "italic"}], "text": "ef"}));
    assert_eq!(document.format().unwrap().size(), Some(18.0));
    undone(&mut document, &before);
}

#[test]
fn block_formats_change_every_selected_block() {
    let mut document = paragraphs(&["a", "b"]);
    document.select_all();
    document.set_block_style(&BlockStyle::Heading(2));
    document.set_align(TextAlign::Center);
    document.set_line_height(Some(2.0));
    let format = document.format().unwrap();
    assert_eq!((format.style, format.align, format.line_height), (BlockStyle::Heading(2), Some(TextAlign::Center), Some(2.0)));
    document.set_block_style(&BlockStyle::Paragraph);
    assert_eq!(shape(&document), "paragraph:a paragraph:b");
    assert_eq!(document.blocks()[1].number("level"), None);
}

#[test]
fn clips_keep_their_structure() {
    let mut document = ready(&sample());
    select(&mut document, (&[1], 5), (&[2, 1, 0], 2));
    let clip = document.copy().unwrap();
    assert!(clip.text().contains("Việt"));
    let mut target = paragraphs(&["đầu cuối"]);
    let before = target.bytes().unwrap();
    place(&mut target, &[0], "đầu ".len());
    target.paste(&clip);
    assert!(shape(&target).starts_with("paragraph:đầu ng Việt"), "{}", shape(&target));
    assert!(shape(&target).ends_with("cuối"));
    undone(&mut target, &before);
    target.paste_text("x\r\ny\tz");
    assert_eq!(shape(&target), "paragraph:đầu x paragraph:y    zcuối");
}

#[test]
fn cut_and_paste_is_the_same_document() {
    let mut document = paragraphs(&["một", "hai", "ba"]);
    let before = document.bytes().unwrap();
    select(&mut document, (&[0], 1), (&[2], 1));
    let clip = document.cut().unwrap();
    assert_eq!(shape(&document), "paragraph:ma");
    document.paste(&clip);
    assert_eq!(document.bytes().unwrap(), before);
}

#[test]
fn find_ignores_accents_on_request() {
    let mut document = paragraphs(&["Đường đi", "duong dai", "x"]);
    let mut query = Query { text: "duong".into(), ..Query::default() };
    assert_eq!(document.find(&query).len(), 2);
    query.match_accents = true;
    assert_eq!(document.find(&query).len(), 1);
    query.match_accents = false;
    assert_eq!(document.replace_all(&query, "phố"), 2);
    assert_eq!(shape(&document), "paragraph:phố đi paragraph:phố dai paragraph:x");
    assert!(document.undo() && !document.can_undo());
    let decomposed = paragraphs(&["cu\u{302}\u{301}c"]);
    assert_eq!(decomposed.find(&Query { text: "cuc".into(), ..Query::default() })[0].head.offset, 7);
}

#[test]
fn find_and_replace_reach_the_headers_in_use() {
    let mut document = sheet(json!([{"type": "paragraph", "content": [{"type": "text", "text": "Mẫu một"}]}]), json!({"header": "Công ty mẫu", "footer": "mẫu, Mẫu", "headerFirst": "mẫu ẩn", "headerEven": "mẫu chẵn", "differentOddEven": true}));
    let bytes = document.bytes().unwrap();
    let query = Query { text: "mẫu".into(), ..Query::default() };
    assert_eq!((document.find(&query).len(), document.found_in_margins(&query)), (1, 4));
    assert_eq!(document.replace_all(&query, "thử"), 5);
    let page = document.page();
    let texts = ["header", "footer", "headerFirst", "headerEven"].map(|key| page.text(key).unwrap());
    assert_eq!(texts, ["Công ty thử", "thử, thử", "mẫu ẩn", "thử chẵn"]);
    undone(&mut document, &bytes);
}

#[test]
fn counts_match_what_is_written() {
    let counts = paragraphs(&["Xin chào bạn", "", "a"]).counts();
    assert_eq!((counts.words, counts.characters, counts.characters_without_spaces, counts.paragraphs), (4, 13, 11, 2));
}

#[test]
fn page_settings_are_undoable() {
    let mut document = ready(&sample());
    let before = document.bytes().unwrap();
    document.set_page("orientation", &"landscape".into());
    assert_eq!(document.page().text("orientation").as_deref(), Some("landscape"));
    undone(&mut document, &before);
}

#[test]
fn a_caret_in_a_link_picks_the_whole_link() {
    let mut document = paragraphs(&["xem trang này"]);
    select(&mut document, (&[0], 4), (&[0], 9));
    document.set_link("https://a.vn");
    place(&mut document, &[0], 6);
    document.pick_link();
    assert_eq!((document.selection().anchor.offset, document.selection().head.offset), (4, 9));
    place(&mut document, &[0], 6);
    document.remove_link();
    assert!(document.blocks()[0].inline().unwrap().runs.iter().all(|run| !run.marks.has(MarkKind::Link)));
}

#[test]
fn half_steps_of_indent_are_kept() {
    let mut document = doc(json!([{"type": "paragraph", "attrs": {"indent": 1.5}, "content": [{"type": "text", "text": "a"}]}]));
    place(&mut document, &[0], 0);
    document.indent(true);
    assert_eq!(document.blocks()[0].number("indent"), Some(2.5));
}

#[test]
fn quoting_over_an_edge_keeps_one_level() {
    let mut document = paragraphs(&["a", "b", "c"]);
    place(&mut document, &[0], 0);
    document.toggle_quote();
    select(&mut document, (&[0, 0], 0), (&[1], 1));
    document.toggle_quote();
    let quoted = shape(&document);
    assert!(!quoted.contains("blockquote[blockquote") && quoted.contains("paragraph:c"));
    assert!(quoted.matches("blockquote").count() > 0 && !quoted.starts_with("paragraph:a"));
}

#[test]
fn find_keeps_its_place_after_letters_that_change_length() {
    let document = paragraphs(&["\u{130}\u{130} abc"]);
    let found = document.find(&Query { text: "abc".into(), ..Query::default() });
    assert_eq!((found[0].anchor.offset, found[0].head.offset), (5, 8));
}

#[test]
fn typing_after_a_pause_is_its_own_step() {
    let mut document = paragraphs(&[""]);
    place(&mut document, &[0], 0);
    document.type_text("a");
    document.type_text("b");
    std::thread::sleep(std::time::Duration::from_millis(600));
    document.type_text("c");
    document.undo();
    assert_eq!(shape(&document), "paragraph:ab");
}
