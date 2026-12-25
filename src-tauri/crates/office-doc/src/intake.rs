use crate::clip::text_of;
use crate::document::{Document, StepKind};
use crate::error::DocError;
use crate::inline::{Inline, OBJECT};
use crate::node::{Blocks, Kind, Node};
use crate::tables::new_cell;
use crate::tree::{self, children_mut, Position};
use crate::{Clip, Selection};
use serde_json::Value as Json;
use std::sync::Arc;

const SEPARATORS: [char; 2] = ['\t', ';'];
const LAST_SEPARATOR: char = ',';

pub struct Part {
    pub title: String,
    pub bytes: Vec<u8>,
    pub preview: String,
}

fn trimmed(piece: &Inline) -> Inline {
    let start = piece.text.len() - piece.text.trim_start().len();
    let end = piece.text.trim_end().len().max(start);
    piece.slice(start..end)
}

fn pieces(line: &Inline, separator: char) -> Vec<Inline> {
    let mut found = Vec::new();
    let mut start = 0;
    for (at, _) in line.text.match_indices(separator) {
        found.push(trimmed(&line.slice(start..at)));
        start = at + separator.len_utf8();
    }
    found.push(trimmed(&line.slice(start..line.text.len())));
    found
}

fn table_of(rows: Vec<Vec<Inline>>, has_header: bool) -> Arc<Node> {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let line = |(index, row): (usize, Vec<Inline>)| {
        let kind = if has_header && index == 0 { Kind::HeaderCell } else { Kind::Cell };
        let filled = row.into_iter().chain(std::iter::repeat_with(Inline::default)).take(columns);
        let cells = filled.map(|text| Node::group(kind, vec![Node::text(Kind::Paragraph, text)]).with(new_cell(kind, 1, Json::Null).attrs.as_deref().cloned().unwrap_or_default()));
        Node::group(Kind::Row, cells.collect())
    };
    Node::group(Kind::Table, rows.into_iter().enumerate().map(line).collect())
}

fn plain(text: &str) -> Inline {
    let clean: String = text.chars().map(|letter| if letter.is_control() { ' ' } else { letter }).filter(|letter| *letter != OBJECT).collect();
    Inline::plain(clean.trim(), Default::default())
}

fn sections(blocks: &[Arc<Node>], level: f64) -> Vec<(Option<String>, Blocks)> {
    let mut found: Vec<(Option<String>, Blocks)> = Vec::new();
    for block in blocks {
        let opens = block.kind == Kind::Heading && block.number("level").unwrap_or(1.0) <= level;
        if opens {
            found.push((Some(text_of(std::slice::from_ref(block), " ").trim().to_owned()), Blocks::new()));
        } else if found.is_empty() {
            found.push((None, Blocks::new()));
        }
        if let Some(last) = found.last_mut() {
            last.1.push(block.clone());
        }
    }
    found.retain(|(_, blocks)| blocks.iter().any(|block| !block.kind.is_text() || block.inline().is_some_and(|text| !text.text.trim().is_empty())));
    found
}

impl Document {
    fn picked_lines(&self) -> Option<(std::ops::RangeInclusive<usize>, usize, Vec<Inline>)> {
        let (start, end) = self.selection.ordered();
        if start == end {
            return None;
        }
        let depth = crate::cut::shared(&start.path, &end.path).min(start.path.len() - 1);
        let holder = &start.path[..depth];
        let lines = start.path[depth]..=end.path[depth];
        let siblings = tree::children_at(&self.blocks, holder).get(lines.clone())?;
        let texts = siblings.iter().map(|node| node.inline().cloned()).collect::<Option<Vec<_>>>()?;
        let is_free = tree::enclosing(&self.blocks, &start.path, Kind::is_cell).is_none();
        is_free.then_some((lines, depth, texts))
    }

    pub fn text_to_table(&mut self) -> bool {
        let Some((lines, depth, texts)) = self.picked_lines() else { return false };
        let separator = SEPARATORS.into_iter().find(|mark| texts.iter().any(|line| line.text.contains(*mark))).unwrap_or(LAST_SEPARATOR);
        let table = table_of(texts.iter().map(|line| pieces(line, separator)).collect(), true);
        let path = self.selection.ordered().0.path[..=depth].to_vec();
        self.transact(StepKind::Other, |document| {
            document.restructure_at(&path, |siblings| {
                siblings.splice(lines, [table]);
            });
            document.place([&path[..], &[0, 0, 0]].concat(), 0);
        });
        true
    }

    fn restructure_at(&mut self, path: &[usize], work: impl FnOnce(&mut Blocks)) {
        let Some((_, holder)) = path.split_last() else { return };
        let Some((first, inner)) = holder.split_first() else {
            let all = 0..self.blocks.len();
            return self.rework(all, work);
        };
        let local = [&[0], inner].concat();
        self.rework(*first..first + 1, |blocks| {
            if let Some(siblings) = children_mut(blocks, &local) {
                work(siblings);
            }
        });
    }

    pub fn insert_cells(&mut self, rows: &[Vec<String>], has_header: bool) {
        let rows = rows.iter().map(|row| row.iter().map(|text| plain(text)).collect()).collect();
        let table = table_of(rows, has_header);
        self.transact(StepKind::Other, |document| document.insert_block(table));
    }

    pub fn append(&mut self, clip: &Clip) {
        self.transact(StepKind::Other, |document| {
            let count = document.blocks.len();
            document.rework(count..count, |blocks| blocks.push(Node::paragraph()));
            document.select(Selection::caret(Position::new(vec![count], 0)));
            document.insert_page_break();
            document.paste(clip);
        });
    }

    pub fn parts_by_heading(&self, level: usize) -> Result<Vec<Part>, DocError> {
        let found = sections(&self.blocks, level as f64);
        found.into_iter().map(|(title, blocks)| Ok(Part { title: title.unwrap_or_default(), preview: text_of(&blocks, "\n"), bytes: self.with_blocks(blocks).bytes()? })).collect()
    }

    pub fn as_clip(&self) -> Clip {
        Clip::of_blocks(self.blocks.clone())
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::doc;
    use crate::{Document, Kind, Opened, Position, Selection};
    use serde_json::{json, Value};

    fn line(text: &str) -> Value {
        json!({"type": "paragraph", "content": [{"type": "text", "text": text}]})
    }

    fn heading(level: u8, text: &str) -> Value {
        json!({"type": "heading", "attrs": {"level": level}, "content": [{"type": "text", "text": text}]})
    }

    fn grid(document: &Document, at: usize) -> Vec<Vec<String>> {
        let table = &document.blocks()[at];
        assert_eq!(table.kind, Kind::Table);
        table.children().iter().map(|row| row.children().iter().map(|cell| cell.children()[0].inline().unwrap().text.clone()).collect()).collect()
    }

    fn pick(document: &mut Document, from: usize, to: usize) {
        document.select(Selection { anchor: Position::new(vec![from], 1), head: Position::new(vec![to], 1) });
    }

    #[test]
    fn lines_become_a_table_and_come_back_with_undo() {
        let mut document = doc(json!([line("mở đầu"), line("Tên\tGiá; đồng"), line(" Cát \t 5,5\tm3"), line("cuối")]));
        let before = document.bytes().unwrap();
        pick(&mut document, 1, 2);
        assert!(document.text_to_table());
        assert_eq!(grid(&document, 1), [["Tên", "Giá; đồng", ""], ["Cát", "5,5", "m3"]]);
        assert_eq!(document.blocks()[1].children()[0].children()[0].kind, Kind::HeaderCell);
        assert!(!document.text_to_table());
        assert!(document.undo());
        assert_eq!(document.bytes().unwrap(), before);
    }

    #[test]
    fn a_caret_or_a_table_is_not_turned_into_a_table() {
        let mut document = doc(json!([line("a,b"), {"type": "horizontalRule"}, line("c,d")]));
        document.select(Selection::caret(Position::new(vec![0], 1)));
        assert!(!document.text_to_table());
        pick(&mut document, 0, 2);
        assert!(!document.text_to_table() && !document.can_undo());
    }

    #[test]
    fn rows_from_a_file_fill_a_table() {
        let mut document = doc(json!([line("")]));
        document.insert_cells(&[vec!["A".into(), "B\nC".into()], vec!["1".into()]], true);
        assert_eq!(grid(&document, 0), [["A", "B C"], ["1", ""]]);
    }

    #[test]
    fn another_document_is_added_on_its_own_page() {
        let mut document = doc(json!([line("một")]));
        let other = doc(json!([heading(1, "hai"), line("ba")]));
        document.append(&other.as_clip());
        let kinds: Vec<Kind> = document.blocks().iter().map(|block| block.kind).collect();
        assert_eq!(kinds, [Kind::Paragraph, Kind::PageBreak, Kind::Heading, Kind::Paragraph]);
        assert!(document.undo() && !document.can_undo());
    }

    #[test]
    fn a_document_is_parted_at_its_headings() {
        let document = doc(json!([line("lời nói đầu"), heading(1, "Một"), line("a"), heading(2, "Nhỏ"), line("b"), heading(1, "Hai")]));
        let titles = |level| document.parts_by_heading(level).unwrap().iter().map(|part| part.title.clone()).collect::<Vec<_>>();
        assert_eq!(titles(1), ["", "Một", "Hai"]);
        assert_eq!(titles(2), ["", "Một", "Nhỏ", "Hai"]);
        let part = &document.parts_by_heading(1).unwrap()[1];
        let Opened::Ready(opened) = Document::open(&part.bytes).unwrap() else { panic!("needs the full editor") };
        assert_eq!(opened.blocks().len(), 4);
        assert_eq!(opened.page(), document.page());
    }
}
