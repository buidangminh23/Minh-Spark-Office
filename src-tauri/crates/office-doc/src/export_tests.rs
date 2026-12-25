use crate::export::Plain;
use crate::printout::Printout;
use crate::{Document, Opened};
use office_paint::{Fonts, Tape};
use serde_json::json;

fn sample() -> Document {
    let text = |text: &str| json!({"type": "text", "text": text});
    let item = |words: &str| json!({"type": "listItem", "content": [{"type": "paragraph", "content": [text(words)]}]});
    let cell = |words: &str| json!({"type": "tableCell", "content": [{"type": "paragraph", "content": [text(words)]}]});
    let content = json!([
        {"type": "tableOfContents"},
        {"type": "heading", "attrs": {"level": 1, "numberLabel": "1."}, "content": [text("Mở đầu")]},
        {"type": "paragraph", "content": [text("Xem "), {"type": "text", "text": "trang chủ", "marks": [{"type": "link", "attrs": {"href": "https://example.com/a"}}]}, {"type": "footnote", "attrs": {"text": "Ghi chú A"}}]},
        {"type": "bulletList", "content": [item("Một"), item("Hai")]},
        {"type": "table", "content": [{"type": "tableRow", "content": [cell("Tên"), cell("a|b")]}]},
        {"type": "pageBreak"},
        {"type": "paragraph", "content": [text("Trang sau")]}
    ]);
    let file = json!({"kind": "doc", "json": {"type": "doc", "content": content}, "page": {}});
    match Document::open(file.to_string().as_bytes()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

#[test]
fn plain_text_keeps_lists_tables_and_notes() {
    let text = Plain::Text.write(&sample(), &mut Fonts::new(), "Mẫu.docx");
    assert!(text.starts_with("MỤC LỤC\n"), "{text}");
    assert!(text.contains("1. Mở đầu\nXem trang chủ[1]\n• Một\n• Hai\nTên\ta|b\n\u{c}\nTrang sau"), "{text}");
    assert!(text.ends_with("----------\n[1] Ghi chú A\n"), "{text}");
}

#[test]
fn markdown_uses_its_own_marks() {
    let text = Plain::Markdown.write(&sample(), &mut Fonts::new(), "Mẫu.docx");
    for wanted in ["# 1. Mở đầu", "Xem [trang chủ](https://example.com/a)[^1]", "- Một\n- Hai", "| Tên | a\\|b |\n| --- | --- |", "[^1]: Ghi chú A"] {
        assert!(text.contains(wanted), "{wanted}\n{text}");
    }
}

#[test]
fn a_web_page_stands_alone() {
    let page = Plain::Web.write(&sample(), &mut Fonts::new(), "Mẫu <1>");
    assert!(page.starts_with("<!DOCTYPE html>") && page.contains("<title>Mẫu &lt;1&gt;</title>"));
    assert!(page.contains("<li>Ghi chú A</li>") && page.contains("href=\"https://example.com/a\""), "{page}");
}

#[test]
fn every_page_is_recorded_with_its_links_and_without_the_canvas() {
    let (document, mut fonts) = (sample(), Fonts::new());
    let mut printout = Printout::new(&document, &mut fonts, "Mẫu", 1.0);
    let size = printout.size();
    assert_eq!(printout.pages(), 2);
    let mut record = |page| {
        let mut tape = Tape::default();
        printout.paint(&mut fonts, &mut office_paint::Surface::recording(&mut tape, size.0, size.1, 1.0), page);
        tape
    };
    let (first, second) = (record(0), record(1));
    assert_eq!(first.links.len(), 1);
    let (area, address) = &first.links[0];
    assert_eq!(address, "https://example.com/a");
    assert!(area.x > 0.0 && area.right() < size.0 && area.y > 0.0 && area.bottom() < size.1, "{area:?}");
    assert!(second.links.is_empty() && !second.marks.is_empty());
}
