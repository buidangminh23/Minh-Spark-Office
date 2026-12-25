use crate::export::marker_of;
use crate::flatten::{Flat, LEVEL_STEP};
use crate::inline::{Inline, Piece, Run};
use crate::marks::{MarkKind, Marks};
use crate::node::{Kind, Node};
use std::ops::Range;
use std::sync::Arc;

const WIDE_SPACE: &str = "&emsp;";
const SPECIAL: [char; 6] = ['\\', '`', '*', '_', '[', ']'];
const WRAPS: [(MarkKind, &str, &str); 6] = [
    (MarkKind::Bold, "**", "**"),
    (MarkKind::Italic, "*", "*"),
    (MarkKind::Strike, "~~", "~~"),
    (MarkKind::Underline, "<u>", "</u>"),
    (MarkKind::Superscript, "<sup>", "</sup>"),
    (MarkKind::Subscript, "<sub>", "</sub>"),
];

fn escaped(text: &str) -> String {
    let mut made = String::with_capacity(text.len());
    for letter in text.chars() {
        if SPECIAL.contains(&letter) {
            made.push('\\');
        }
        match letter {
            '<' => made.push_str("&lt;"),
            _ => made.push(letter),
        }
    }
    made
}

fn address(url: &str) -> String {
    url.replace(' ', "%20").replace('(', "%28").replace(')', "%29")
}

fn marked(text: &str, marks: &Marks) -> String {
    let words = text.trim();
    if words.is_empty() {
        return text.to_owned();
    }
    let start = text.len() - text.trim_start().len();
    let (lead, tail) = (&text[..start], &text[start + words.len()..]);
    let mut made = if marks.has(MarkKind::Code) { format!("`{}`", words.replace('`', "'")) } else { escaped(words) };
    for (_, open, close) in WRAPS.iter().filter(|wrap| marks.has(wrap.0)) {
        made = format!("{open}{made}{close}");
    }
    if let Some(url) = marks.attr(MarkKind::Link, "href") {
        made = format!("[{made}]({})", address(&url));
    }
    format!("{lead}{made}{tail}")
}

fn words_of(inline: &Inline, line_break: &str) -> String {
    let run = |(range, run): (Range<usize>, &Run)| match &run.piece {
        Piece::Text if run.marks.has(MarkKind::Superscript) => note_mark(&inline.text[range.clone()]).unwrap_or_else(|| marked(&inline.text[range], &run.marks)),
        Piece::Text => marked(&inline.text[range], &run.marks),
        Piece::Break => line_break.to_owned(),
        Piece::Image(picture) => format!("![{}]({})", escaped(&picture.attrs.text("alt").unwrap_or_default()), address(picture.source().unwrap_or_default())),
        Piece::Atom(_) => String::new(),
    };
    inline.ranges().map(run).collect()
}

fn note_mark(text: &str) -> Option<String> {
    let number = text.strip_prefix('[')?.strip_suffix(']')?;
    number.parse::<usize>().ok().map(|number| format!("[^{number}]"))
}

fn line_start(text: &str) -> String {
    let words = text.trim_start_matches(' ');
    let steps = (text.len() - words.len()) / LEVEL_STEP.len();
    if steps > 0 {
        return format!("{}{words}", WIDE_SPACE.repeat(steps));
    }
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && text[digits..].starts_with(". ") {
        return format!("{}\\{}", &text[..digits], &text[digits..]);
    }
    if ["# ", "## ", "### ", "> ", "- ", "+ ", "|"].iter().any(|mark| text.starts_with(mark)) { format!("\\{text}") } else { text.to_owned() }
}

fn cell_words(cell: &Node) -> String {
    let words = |child: &Arc<Node>| child.inline().map_or_else(|| cell_words(child), |inline| words_of(inline, "<br>"));
    cell.children().iter().map(words).collect::<Vec<_>>().join("<br>").replace('|', "\\|").replace('\n', "<br>")
}

fn table(node: &Node) -> String {
    let wide = node.children().iter().map(|row| row.children().len()).max().unwrap_or_default();
    let mut lines: Vec<String> = Vec::new();
    for row in node.children() {
        let mut cells: Vec<String> = row.children().iter().map(|cell| cell_words(cell)).collect();
        cells.resize(wide, String::new());
        lines.push(format!("| {} |", cells.join(" | ")));
        if lines.len() == 1 {
            lines.push(format!("|{}", " --- |".repeat(wide)));
        }
    }
    lines.join("\n")
}

fn indented(text: &str, width: usize) -> String {
    let step = " ".repeat(width);
    text.lines().enumerate().map(|(index, line)| if index == 0 || line.is_empty() { line.to_owned() } else { format!("{step}{line}") }).collect::<Vec<_>>().join("\n")
}

fn list(node: &Node) -> String {
    let item = |(index, item): (usize, &Arc<Node>)| {
        let marker = match node.kind {
            Kind::BulletList => "- ".to_owned(),
            Kind::TaskList => format!("- {}", marker_of(node, item, index)),
            _ => marker_of(node, item, index),
        };
        let width = if node.kind == Kind::OrderedList { marker.len() } else { 2 };
        format!("{marker}{}", indented(&item.children().iter().map(|child| block(child)).collect::<Vec<_>>().join("\n"), width))
    };
    node.children().iter().enumerate().map(item).collect::<Vec<_>>().join("\n")
}

fn block(node: &Node) -> String {
    match node.kind {
        Kind::BulletList | Kind::OrderedList | Kind::TaskList => list(node),
        Kind::Table => table(node),
        Kind::Rule | Kind::PageBreak => "---".to_owned(),
        Kind::Quote => blocks(node.children()).lines().map(|line| format!("> {line}").trim_end().to_owned()).collect::<Vec<_>>().join("\n"),
        Kind::CodeBlock => format!("```\n{}\n```", node.inline().map(|inline| inline.text.as_str()).unwrap_or_default()),
        Kind::Heading => format!("{} {}", "#".repeat(usize::from(node.level().clamp(1, 6))), node.inline().map(|inline| words_of(inline, " ")).unwrap_or_default()),
        _ => node.inline().map_or_else(|| blocks(node.children()), |inline| line_start(&words_of(inline, "  \n"))),
    }
}

fn blocks(nodes: &[Arc<Node>]) -> String {
    nodes.iter().map(|node| block(node)).filter(|text| !text.trim().is_empty()).collect::<Vec<_>>().join("\n\n")
}

pub fn markdown(flat: &Flat) -> String {
    let notes: String = flat.notes.iter().zip(1..).map(|(note, number)| format!("\n[^{number}]: {}", indented(note, 4))).collect();
    let body = blocks(&flat.blocks);
    if notes.is_empty() { format!("{body}\n") } else { format!("{body}\n{notes}\n") }
}
