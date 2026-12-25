use crate::page_tests::{lines, sheet, DOT};
use crate::tests::{place, ready, shape, undone};
use crate::view_tests::{Screen, PAGE_X, TEXT_X, TEXT_Y};
use crate::*;
use office_paint::Rect;
use serde_json::{json, Value};

fn atom(name: &str, attrs: Value) -> Value {
    json!({"type": name, "attrs": attrs})
}

fn para(content: Vec<Value>) -> Value {
    json!({"type": "paragraph", "content": content})
}

fn text(words: &str) -> Value {
    json!({"type": "text", "text": words})
}

fn head(level: u8, words: &str) -> Value {
    json!({"type": "heading", "attrs": {"level": level}, "content": [text(words)]})
}

fn labels(screen: &Screen, slot: usize) -> Vec<String> {
    screen.view.slots[slot].labels.words.iter().map(|entry| entry.2.clone()).collect()
}

fn rows(screen: &Screen, slot: usize) -> Vec<(String, u8, Option<String>)> {
    screen.view.slots[slot].labels.lists[0].1.iter().map(|line| (line.text.clone(), line.level, line.page.clone())).collect()
}

fn break_page() -> Value {
    json!({"type": "pageBreak"})
}

const ATOMS: [(&str, &str); 14] = [
    ("equation", r##"{"latex":"\\frac{a}{b}","display":true,"numbered":true,"align":"left","size":150,"color":"#c00000","boxed":true,"kept":1}"##),
    ("docField", r#"{"kind":"filename","format":"","fid":"f1","kept":1}"#),
    ("fileObject", r#"{"name":"so-lieu.xlsx","size":2048,"mime":"x","data":"data:x;base64,AAAA"}"#),
    ("esignField", r#"{"kind":"signature","signer":"Bên A","value":null,"image":null,"signedAt":null}"#),
    ("smartChip", r#"{"kind":"status","value":"Đang làm","options":"a|b"}"#),
    ("citation", r#"{"sourceId":"s1"}"#),
    ("bookmark", r#"{"name":"moc"}"#),
    ("crossRef", r#"{"target":"moc","show":"text"}"#),
    ("indexEntry", r#"{"term":"bê tông"}"#),
    ("authorityEntry", r#"{"text":"Luật mẫu","short":"","category":"Luật"}"#),
    ("footnote", r#"{"text":"Ghi chú","kind":"foot"}"#),
    ("footnote", r#"{"text":"Ghi chú cuối","kind":"end"}"#),
    ("mergeField", r#"{"name":"Họ tên"}"#),
    ("mergeBlock", r#"{"kind":"next","options":"{}"}"#),
];

#[test]
fn every_inline_object_opens_edits_undoes_and_comes_back() {
    for (name, attrs) in ATOMS {
        let own: Value = serde_json::from_str(attrs).unwrap();
        let mut document = sheet(json!([para(vec![text("trước "), atom(name, own.clone()), text(" sau")])]), json!({}));
        let before = document.bytes().unwrap();
        place(&mut document, &[0], 6);
        document.type_text("X");
        let written: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
        let content = &written["json"]["content"][0]["content"];
        assert_eq!((&content[1]["type"], &content[1]["attrs"]), (&json!(name), &own), "{name}");
        assert_eq!(content[0]["text"], "trưXớc ", "{name}");
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        undone(&mut document, &before);
        let copied = html::write(document.blocks());
        assert_eq!(shape(&ready(&serde_json::to_vec(&json!({"kind": "doc", "json": copied})).unwrap())), shape(&document), "{name}");
    }
}

#[test]
fn an_object_is_one_step_for_the_caret_and_is_deleted_whole() {
    let mut document = sheet(json!([para(vec![text("a"), atom("smartChip", json!({"kind": "status", "value": "Đang làm"})), text("b")])]), json!({}));
    let mut screen = Screen::new(&document);
    let mut left = |at: usize| screen.view.caret_area(&Position::new(vec![0], at), false, &mut screen.fonts).unwrap().0 as f32;
    assert!(left(4) - left(1) > 60.0);
    place(&mut document, &[0], 4);
    document.backspace(Unit::Letter);
    assert_eq!(document.blocks()[0].inline().unwrap().text, "ab");
}

#[test]
fn equations_are_drawn_numbered_and_kept_on_their_own_line() {
    let equation = |latex: &str, more: Value| {
        let mut attrs = json!({"latex": latex});
        attrs.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        atom("equation", attrs)
    };
    let red = |pixel: [u8; 3]| pixel[0] > 120 && pixel[1] < 90 && pixel[2] < 90;
    let content = json!([
        para(vec![text("Có "), equation(r"\frac{a}{b}", json!({"color": "#c00000", "display": true, "numbered": true, "boxed": true})), text(" và")]),
        para(vec![text("nhỏ "), equation("x^2", json!({}))]),
        para(vec![equation(r"\sqrt{2}", json!({"display": true, "numbered": true}))]),
        para(vec![equation(r"\lạ{x}", json!({}))]),
    ]);
    let document = sheet(content, json!({}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert_eq!((labels(&screen, 0), labels(&screen, 1), labels(&screen, 2)), (vec!["(1)".to_owned()], vec![], vec!["(2)".to_owned()]));
    let unit = |slot: usize| screen.view.slots[slot].laid.as_ref().unwrap().units[0].text().unwrap();
    assert_eq!((unit(0).lines.len(), unit(1).lines.len(), unit(2).lines.len()), (3, 1, 1));
    let height = screen.view.slots[0].laid.as_ref().unwrap().units[0].height;
    let middle = Rect::new(TEXT_X + 250.0, TEXT_Y, 100.0, height);
    let end = Rect::new(TEXT_X + 570.0, TEXT_Y, 32.0, height);
    assert!(screen.count(middle, red) > 40 && screen.count(end, red) > 5);
    assert!(unit(3).art.is_empty() && unit(0).art.len() == 1);
}

#[test]
fn fields_show_the_page_the_title_and_the_properties() {
    let field = |kind: &str| atom("docField", json!({"kind": kind}));
    let content = json!([para(vec![field("page"), field("numpages"), field("numwords"), field("title"), field("author"), field("company")]), break_page(), para(vec![text("hai ba "), field("page")])]);
    let document = sheet(content, json!({"pageNumberStart": 5, "properties": {"author": "Nguyễn Văn A"}}));
    let mut screen = Screen::new(&document);
    screen.view.set_title("Bao cao.docx");
    screen.view.refresh(&document, &mut screen.fonts);
    assert_eq!(labels(&screen, 0), ["5", "2", "2", "Bao cao", "Nguyễn Văn A", "[Đơn vị]"]);
    assert_eq!(labels(&screen, 2), ["6"]);
}

#[test]
fn references_follow_the_text_they_point_to() {
    let mark = atom("bookmark", json!({"name": "moc"}));
    let to = |show: &str| atom("crossRef", json!({"target": "moc", "show": show}));
    let lost = atom("crossRef", json!({"target": "mất", "show": "text"}));
    let content = json!([para(vec![to("text"), to("page"), lost, atom("citation", json!({"sourceId": "s1"})), atom("citation", json!({"sourceId": "s9"}))]), break_page(), para(vec![mark, text("Phần hai")])]);
    let source = json!({"id": "s1", "type": "book", "authors": "Trần B", "title": "Sách", "year": "2021"});
    let mut document = sheet(content, json!({"sources": [source], "citationStyle": "apa"}));
    let mut screen = Screen::new(&document);
    assert_eq!(labels(&screen, 0), ["Phần hai", "trang 2", "[không tìm thấy]", "(Trần B, 2021)", "[?]"]);
    let end = document.blocks()[2].inline().unwrap().len();
    place(&mut document, &[2], end);
    document.type_text(" mới");
    screen.view.refresh(&document, &mut screen.fonts);
    assert_eq!(labels(&screen, 0)[0], "Phần hai mới");
}

fn note(words: &str, kind: &str) -> Value {
    atom("footnote", json!({"text": words, "kind": kind}))
}

#[test]
fn notes_are_numbered_and_listed_under_their_page() {
    let mut content = lines(60);
    content[2] = para(vec![text("một"), note("Chú thích đầu", "foot"), note("Cuối tài liệu", "end")]);
    content[50] = para(vec![text("hai"), note("Chú thích sau", "foot")]);
    let plain = Screen::new(&sheet(json!(lines(60)), json!({})));
    let document = sheet(json!(content), json!({}));
    let mut screen = Screen::new(&document);
    assert_eq!(labels(&screen, 2), ["1", "i"]);
    assert_eq!(labels(&screen, 50), ["2"]);
    assert_eq!(screen.view.notes_of(0), [("1".to_owned(), "Chú thích đầu".to_owned())]);
    let on_first = |screen: &Screen| screen.view.places.iter().filter(|place| place.page == 0).count();
    assert!(on_first(&screen) < on_first(&plain));
    let last = screen.view.places.iter().rfind(|place| place.page == 0).unwrap();
    assert!(last.y + last.height <= 1123.0 - 96.0 - screen.view.reserves[0] + 0.1);
    screen.view.scroll_by(0.0, 500.0);
    screen.paint(&document);
    let foot = Rect::new(TEXT_X, crate::view_tests::PAGE_Y + 1123.0 - 96.0 - 16.0 - 500.0, 200.0, 16.0);
    assert!(screen.count(foot, |pixel| pixel[0] < 160) > 60);
    let own = sheet(json!(content), json!({"footnoteFormat": "symbol", "endnoteFormat": "lower-alpha", "footnoteRestart": "page"}));
    let screen = Screen::new(&own);
    assert_eq!((labels(&screen, 2), labels(&screen, 50)), (vec!["*".to_owned(), "a".to_owned()], vec!["*".to_owned()]));
}

#[test]
fn a_contents_list_follows_the_headings_and_leads_to_them() {
    let list = atom("tableOfContents", json!({"levels": 2, "leader": "dots"}));
    let mut document = sheet(json!([list, head(1, "Mở đầu"), break_page(), head(2, "Phạm vi"), head(3, "Quá sâu")]), json!({}));
    let before = document.bytes().unwrap();
    let mut screen = Screen::new(&document);
    assert_eq!(rows(&screen, 0), [("Mở đầu".to_owned(), 1, Some("1".to_owned())), ("Phạm vi".to_owned(), 2, Some("2".to_owned()))]);
    screen.paint(&document);
    let target = (0..200).map(|step| TEXT_Y + step as f32).filter_map(|y| screen.view.target_at(&document, &mut screen.fonts, (TEXT_X + 40.0, y))).last().unwrap();
    assert_eq!(target.path, [3]);
    assert!(screen.count(Rect::new(PAGE_X + 100.0, TEXT_Y, 590.0, 140.0), |pixel| pixel == [0x94, 0xa3, 0xb8]) > 100);
    place(&mut document, &[1], 0);
    document.type_text("Lời ");
    screen.view.refresh(&document, &mut screen.fonts);
    assert_eq!(rows(&screen, 0)[0].0, "Lời Mở đầu");
    undone(&mut document, &before);
}

#[test]
fn the_other_lists_gather_what_the_text_marks() {
    let term = |term: &str| atom("indexEntry", json!({"term": term}));
    let law = |text: &str, category: &str| atom("authorityEntry", json!({"text": text, "short": "", "category": category}));
    let caption = json!({"type": "paragraph", "attrs": {"captionKind": "Hình"}, "content": [text("Hình 1. Mặt bằng")]});
    let content = json!([
        para(vec![term("bê tông: mác"), term("ăn mòn"), term("an toàn"), law("Luật Xây dựng", "Luật"), law("Nghị định mẫu", ""), note("Hết", "end"), atom("citation", json!({"sourceId": "s1"}))]),
        caption,
        atom("figureList", json!({"captionKind": null})),
        atom("docIndex", json!({})),
        atom("authorityList", json!({"category": "all"})),
        atom("endnoteList", json!({})),
        atom("bibliography", json!({"columns": 2})),
    ]);
    let source = json!({"id": "s1", "type": "book", "authors": "Trần B", "title": "Sách", "year": "2021"});
    let document = sheet(content, json!({"sources": [source]}));
    let mut screen = Screen::new(&document);
    let words = |slot: usize| rows(&screen, slot).into_iter().map(|row| row.0).collect::<Vec<_>>();
    assert_eq!(words(2), ["Hình 1. Mặt bằng"]);
    assert_eq!(words(3), ["an toàn  1", "ăn mòn  1", "bê tông", "mác  1"]);
    assert_eq!(words(4), ["Khác", "Nghị định mẫu", "Luật", "Luật Xây dựng"]);
    assert_eq!(words(5), ["i. Hết"]);
    assert_eq!(words(6), ["Trần B (2021). Sách."]);
    screen.paint(&document);
}

#[test]
fn chips_files_signatures_and_videos_are_drawn() {
    let green = |pixel: [u8; 3]| pixel == [0xec, 0xfd, 0xf5];
    let area = Rect::new(TEXT_X, TEXT_Y - 2.0, 500.0, 90.0);
    let drawn = |content: Value, wanted: fn([u8; 3]) -> bool| {
        let document = sheet(json!([content]), json!({}));
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        screen.count(area, wanted)
    };
    assert!(drawn(para(vec![atom("smartChip", json!({"kind": "status", "value": "Xong"}))]), green) > 300);
    assert!(drawn(para(vec![atom("fileObject", json!({"name": "a.pdf"}))]), |pixel| pixel == [0xf8, 0xfa, 0xfc]) > 500);
    assert!(drawn(para(vec![atom("esignField", json!({"kind": "signature", "signer": "A"}))]), |pixel| pixel == [0xfe, 0xf9, 0xc3]) > 1500);
    assert!(drawn(para(vec![atom("esignField", json!({"kind": "signature", "image": DOT}))]), |pixel| pixel == [0x1e, 0x3a, 0x8a]) >= 200);
    assert!(drawn(para(vec![atom("bookmark", json!({"name": "a"}))]), |pixel| pixel == [0xd9, 0x8e, 0x04]) > 30);
    assert!(drawn(atom("videoEmbed", json!({"url": "https://example.com/v", "width": 100})), |pixel| pixel == [0x0f, 0x17, 0x2a]) > 20_000);
}
