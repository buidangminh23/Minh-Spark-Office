use super::{read, write};
use crate::marks::MarkKind;
use crate::node::{Kind, Node};
use crate::tests::{outline, paragraphs, place, ready, sample, select};
use crate::Clip;

fn shape(html: &str) -> String {
    read(html).0.iter().map(|node| outline(node)).collect::<Vec<_>>().join(" ")
}

fn marks(node: &Node, at: usize) -> crate::Marks {
    node.inline().unwrap().runs[at].marks.clone()
}

#[test]
fn a_page_becomes_blocks() {
    let html = "<html><head><style>p{color:red}</style></head><body>\n<h2>Báo  cáo</h2>\n<p>Một <b>đậm</b>\n dòng<br>hai</p><p>&nbsp;</p><ul><li>a<ul><li>b</li></ul></li><li><p>c</p></li></ul><blockquote>trích</blockquote><hr><pre>x\n  y</pre>lẻ</body></html>";
    assert_eq!(shape(html), "heading:Báo cáo paragraph:Một đậm dòng\nhai paragraph: bulletList[listItem[paragraph:a bulletList[listItem[paragraph:b]]] listItem[paragraph:c]] blockquote[paragraph:trích] horizontalRule[] codeBlock:x\n  y paragraph:lẻ");
}

#[test]
fn rows_without_their_table_stay_a_table() {
    let html = "<col width=64><tr height=20><td style='background:#FFFF00'>Tên</td><td>Số</td></tr><tr><td colspan=2 align=right><b>Tổng</b></td></tr>";
    let (blocks, _) = read(html);
    assert_eq!(blocks.iter().map(|node| outline(node)).collect::<String>(), "table[tableRow[tableCell[paragraph:Tên] tableCell[paragraph:Số]] tableRow[tableCell[paragraph:Tổng]]]");
    let rows = blocks[0].children();
    assert_eq!(rows[0].children()[0].word("backgroundColor").as_deref(), Some("#FFFF00"));
    assert_eq!(rows[1].children()[0].number("colspan"), Some(2.0));
    assert_eq!(rows[1].children()[0].children()[0].word("textAlign").as_deref(), Some("right"));
}

#[test]
fn styles_become_marks() {
    let (blocks, skipped) = read("<b style='font-weight:normal'><p><span style=\"font-family:Arial;font-size:16px;color:#C00000;background-color:transparent\">đỏ</span><a href='https://a.vn'>x</a><a href='javascript:alert(1)'>y</a><img src='https://a.vn/a.png'></p></b>");
    let first = marks(&blocks[0], 0);
    assert_eq!(first.attr(MarkKind::TextStyle, "fontSize").as_deref(), Some("12pt"));
    assert_eq!(first.attr(MarkKind::TextStyle, "color").as_deref(), Some("#C00000"));
    assert!(!first.has(MarkKind::Bold) && !first.has(MarkKind::Highlight));
    assert!(marks(&blocks[0], 1).has(MarkKind::Link) && !marks(&blocks[0], 2).has(MarkKind::Link));
    assert_eq!(skipped, 1);
}

#[test]
fn word_lists_become_lists() {
    let item = |level: usize, marker: &str, text: &str| format!("<p class=MsoListParagraph style='margin-left:36pt;mso-list:l0 level{level} lfo1'><![if !supportLists]><span><span style='mso-list:Ignore'>{marker}<span>&nbsp;&nbsp;</span></span></span><![endif]>{text}<o:p></o:p></p>");
    let html = [item(1, "1.", "một"), item(2, "·", "con"), item(1, "2.", "hai"), "<p>hết</p>".to_owned()].concat();
    assert_eq!(shape(&html), "orderedList[listItem[paragraph:một bulletList[listItem[paragraph:con]]] listItem[paragraph:hai]] paragraph:hết");
}

#[test]
fn deep_and_broken_pages_are_read() {
    let deep = format!("{}chữ{}", "<div><ul><li>".repeat(800), "</li></ul></div>".repeat(800));
    assert!(shape(&deep).contains("chữ"));
    assert_eq!(shape(""), "");
    assert_eq!(shape("<table></table><p"), "");
}

#[test]
fn what_is_copied_reads_back() {
    let document = ready(&sample());
    let blocks = document.blocks();
    let (back, _) = read(&write(blocks));
    let kinds = |blocks: &[std::sync::Arc<Node>]| blocks.iter().map(|node| if node.kind == Kind::TaskList { Kind::BulletList } else if node.kind == Kind::PageBreak { Kind::Rule } else { node.kind }).collect::<Vec<_>>();
    assert_eq!(kinds(&back), kinds(blocks));
    assert_eq!(back[1], read(&write(&back[1..2])).0[0]);
}

#[test]
fn a_formatted_piece_joins_the_line_it_is_pasted_in() {
    let mut document = paragraphs(&["đầu cuối"]);
    place(&mut document, &[0], 6);
    let (clip, _) = Clip::from_html("<span style='font-weight:700'>giữa</span>").unwrap();
    document.paste(&clip);
    assert_eq!(outline(&document.blocks()[0]), "paragraph:đầugiữa cuối");
    assert!(Clip::from_html("<style>a{}</style>").is_none());
}

#[test]
fn cells_are_copied_and_pasted_as_cells() {
    let mut document = ready(&sample());
    select(&mut document, (&[6, 0, 1, 0], 1), (&[6, 1, 1, 0], 0));
    let clip = document.cut().unwrap();
    assert_eq!(clip.text(), "B\nô hai");
    assert_eq!(outline(&document.blocks()[6]), "table[tableRow[tableHeader[paragraph:A] tableHeader[paragraph:]] tableRow[tableCell[paragraph:một ô] tableCell[paragraph:]]]");
    place(&mut document, &[6, 1, 0, 0], 0);
    document.paste(&clip);
    assert_eq!(outline(&document.blocks()[6]), "table[tableRow[tableHeader[paragraph:A] tableHeader[paragraph:]] tableRow[tableCell[paragraph:B] tableCell[paragraph:]] tableRow[tableCell[paragraph:ô hai] tableCell[paragraph:]]]");
    document.undo();
    document.undo();
    assert_eq!(outline(&document.blocks()[6]), outline(&ready(&sample()).blocks()[6]));
}

#[test]
fn table_commands_reach_every_picked_cell() {
    let mut document = ready(&sample());
    select(&mut document, (&[6, 0, 0, 0], 0), (&[6, 0, 1, 0], 1));
    document.set_cell_color(Some("#ff0000"));
    let filled = |document: &crate::Document| document.blocks()[6].children()[0].children().iter().filter(|cell| cell.word("backgroundColor").is_some()).count();
    assert_eq!(filled(&document), 2);
    document.delete_row();
    assert_eq!(document.blocks()[6].children().len(), 1);
}

#[test]
fn a_table_pasted_into_a_cell_grows_the_table() {
    let mut document = ready(&sample());
    place(&mut document, &[6, 1, 1, 0], 0);
    let (clip, _) = Clip::from_html("<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>").unwrap();
    document.paste(&clip);
    let table = &document.blocks()[6];
    assert_eq!(table.children().len(), 3);
    assert!(table.children().iter().all(|row| row.children().len() == 3));
    assert_eq!(outline(&table.children()[2].children()[2]), "tableCell[paragraph:4]");
}
