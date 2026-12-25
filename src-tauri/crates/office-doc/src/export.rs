use crate::atom::AtomKind;
use crate::document::Document;
use crate::flatten::{flatten, Flat};
use crate::html::{escaped, write};
use crate::inline::{Inline, Piece};
use crate::markdown::markdown;
use crate::node::{Kind, Node};
use crate::sheet::Sheet;
use office_paint::Fonts;
use std::sync::Arc;

const RULE: &str = "----------";
const PAGE_STYLE: &str = "table{border-collapse:collapse;width:100%}th,td{border:1px solid #c8ced8;padding:6px 10px;vertical-align:top}th{background:#f3f5f9}img{max-width:100%;height:auto}blockquote{margin:0 0 12px;padding:8px 14px;background:#f5f6f8;color:#555}pre{background:#f5f6f8;padding:12px;white-space:pre-wrap}.doc-notes{margin-top:32px;font-size:.9em}";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plain {
    Web,
    Markdown,
    Text,
}

impl Plain {
    pub fn write(self, document: &Document, fonts: &mut Fonts, title: &str) -> String {
        let flat = flatten(document, fonts, title);
        match self {
            Self::Web => web_page(&flat, document, title),
            Self::Markdown => markdown(&flat),
            Self::Text => plain_text(&flat),
        }
    }

    pub fn keeps_equations(self) -> bool {
        self != Self::Web
    }
}

impl Document {
    pub fn has_equations(&self) -> bool {
        !self.atoms(AtomKind::Equation).is_empty()
    }
}

fn web_page(flat: &Flat, document: &Document, title: &str) -> String {
    let sheet = Sheet::read(document.page());
    let notes: String = flat.notes.iter().map(|note| format!("<li>{}</li>", escaped(note))).collect();
    let notes = if notes.is_empty() { notes } else { format!("<section class=\"doc-notes\"><hr><ol>{notes}</ol></section>") };
    let style = format!("body{{font-family:\"{}\",Arial,sans-serif;font-size:{}px;max-width:820px;margin:40px auto;padding:0 24px;line-height:1.6;color:#1e2430}}{PAGE_STYLE}", escaped(&sheet.text.family), sheet.text.size);
    format!("<!DOCTYPE html><html lang=\"vi\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{}</title><style>{style}</style></head><body>{}{notes}</body></html>", escaped(title), write(&flat.blocks))
}

fn words_of(inline: &Inline) -> String {
    let run = |(range, run): (std::ops::Range<usize>, &crate::inline::Run)| match &run.piece {
        Piece::Text => inline.text[range].to_owned(),
        Piece::Break => "\n".to_owned(),
        Piece::Image(picture) => picture.attrs.text("alt").filter(|alt| !alt.is_empty()).map_or_else(|| "[Ảnh]".to_owned(), |alt| format!("[Ảnh: {alt}]")),
        Piece::Atom(_) => String::new(),
    };
    inline.ranges().map(run).collect()
}

pub(crate) fn marker_of(list: &Node, item: &Node, index: usize) -> String {
    match list.kind {
        Kind::OrderedList => format!("{}. ", list.number("start").map_or(1, |start| start as usize) + index),
        Kind::TaskList => (if item.flag("checked") { "[x] " } else { "[ ] " }).to_owned(),
        _ => "• ".to_owned(),
    }
}

fn row_line(row: &Node) -> String {
    let cell = |cell: &Arc<Node>| cell.children().iter().flat_map(|child| lines_of(child, "")).collect::<Vec<_>>().join("\n").trim().to_owned();
    row.children().iter().map(cell).collect::<Vec<_>>().join("\t")
}

fn item_lines(item: &Node, marker: &str, indent: &str) -> Vec<String> {
    let rest = format!("{indent}{}", " ".repeat(marker.chars().count()));
    let mut lines: Vec<String> = item.children().iter().flat_map(|child| lines_of(child, &rest)).collect();
    if let Some(first) = lines.first_mut() {
        *first = format!("{indent}{marker}{}", first.strip_prefix(&rest).unwrap_or(first));
    }
    lines
}

fn lines_of(node: &Node, indent: &str) -> Vec<String> {
    match node.kind {
        Kind::BulletList | Kind::OrderedList | Kind::TaskList => node.children().iter().enumerate().flat_map(|(index, item)| item_lines(item, &marker_of(node, item, index), indent)).collect(),
        Kind::Table => node.children().iter().map(|row| row_line(row)).collect(),
        Kind::CodeBlock => node.inline().map(|inline| inline.text.lines().map(|line| format!("{indent}{line}")).collect()).unwrap_or_default(),
        Kind::Rule => vec![RULE.to_owned()],
        Kind::PageBreak => vec!["\u{c}".to_owned()],
        _ => match node.inline() {
            Some(inline) => vec![format!("{indent}{}", words_of(inline))],
            None => node.children().iter().flat_map(|child| lines_of(child, indent)).collect(),
        },
    }
}

fn plain_text(flat: &Flat) -> String {
    let body = flat.blocks.iter().flat_map(|node| lines_of(node, "")).collect::<Vec<_>>().join("\n");
    if flat.notes.is_empty() {
        return format!("{body}\n");
    }
    let notes = flat.notes.iter().zip(1..).map(|(note, number)| format!("[{number}] {note}\n")).collect::<String>();
    format!("{body}\n\n{RULE}\n{notes}")
}
