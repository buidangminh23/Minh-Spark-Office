use super::rules::dressed;
use crate::atom::Atom;
use crate::inline::{Inline, Piece};
use crate::marks::{MarkKind, Marks};
use crate::node::{Body, Kind, Node};
use std::sync::Arc;

const CELL_STYLE: &str = "border:1px solid #94a3b8;padding:4px 8px;vertical-align:top";

pub(super) fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn style_of(marks: &Marks) -> String {
    let named = [("fontFamily", "font-family"), ("fontSize", "font-size"), ("color", "color")];
    let mut style: String = named.iter().filter_map(|(key, name)| Some(format!("{name}:{};", marks.attr(MarkKind::TextStyle, key)?))).collect();
    if marks.has(MarkKind::Highlight) {
        style += &format!("background-color:{};", marks.attr(MarkKind::Highlight, "color").unwrap_or_else(|| "#ffff00".to_owned()));
    }
    style
}

fn marked(text: String, marks: &Marks) -> String {
    let tags = [(MarkKind::Bold, "strong"), (MarkKind::Italic, "em"), (MarkKind::Underline, "u"), (MarkKind::Strike, "s"), (MarkKind::Code, "code"), (MarkKind::Subscript, "sub"), (MarkKind::Superscript, "sup")];
    let style = style_of(marks);
    let mut text = if style.is_empty() { text } else { format!("<span style=\"{}\">{text}</span>", escaped(&style)) };
    for (_, tag) in tags.iter().filter(|(kind, _)| marks.has(*kind)) {
        text = format!("<{tag}>{text}</{tag}>");
    }
    match marks.attr(MarkKind::Link, "href") {
        Some(address) => format!("<a href=\"{}\">{text}</a>", escaped(&address)),
        None => text,
    }
}

fn write_atom(atom: &Atom, marks: &Marks) -> String {
    let Some((tag, attrs)) = dressed(atom.kind.name(), &atom.attrs) else { return String::new() };
    marked(format!("<{tag}{attrs}>{}</{tag}>", escaped(&atom.label())), marks)
}

pub(crate) fn write_inline(inline: &Inline) -> String {
    let run = |(range, run): (std::ops::Range<usize>, &crate::inline::Run)| match &run.piece {
        Piece::Text => marked(escaped(&inline.text[range]), &run.marks),
        Piece::Break => "<br>".to_owned(),
        Piece::Atom(atom) => write_atom(atom, &run.marks),
        Piece::Image(picture) => {
            let width = picture.attrs.number("width").map_or_else(String::new, |width| format!(" width=\"{width}\""));
            format!("<img src=\"{}\" alt=\"{}\"{width}>", escaped(picture.source().unwrap_or_default()), escaped(&picture.attrs.text("alt").unwrap_or_default()))
        }
    };
    inline.ranges().map(run).collect()
}

fn tag_of(node: &Node) -> String {
    match node.kind {
        Kind::Paragraph => "p".to_owned(),
        Kind::Heading => format!("h{}", node.level().clamp(1, 6)),
        Kind::CodeBlock => "pre".to_owned(),
        Kind::BulletList | Kind::TaskList => "ul".to_owned(),
        Kind::OrderedList => "ol".to_owned(),
        Kind::ListItem | Kind::TaskItem => "li".to_owned(),
        Kind::Quote => "blockquote".to_owned(),
        Kind::Rule | Kind::PageBreak => "hr".to_owned(),
        Kind::Table => "table".to_owned(),
        Kind::Row => "tr".to_owned(),
        Kind::Cell => "td".to_owned(),
        Kind::HeaderCell => "th".to_owned(),
        _ => "div".to_owned(),
    }
}

fn attrs_of(node: &Node) -> String {
    let mut style = node.word("textAlign").map_or_else(String::new, |align| format!("text-align:{align}"));
    let mut attrs = String::new();
    match node.kind {
        Kind::Table => style = "border-collapse:collapse".to_owned(),
        Kind::OrderedList => attrs = node.number("start").map_or_else(String::new, |start| format!(" start=\"{start}\"")),
        Kind::Cell | Kind::HeaderCell => {
            style = CELL_STYLE.to_owned();
            if let Some(fill) = node.word("backgroundColor") {
                style += &format!(";background-color:{fill}");
            }
            for key in ["colspan", "rowspan"] {
                if let Some(span) = node.number(key).filter(|span| *span > 1.0) {
                    attrs += &format!(" {key}=\"{span}\"");
                }
            }
        }
        kind if kind.is_box() => attrs = node.attrs.as_ref().and_then(|own| dressed(kind.name(), own)).map_or_else(String::new, |own| own.1),
        _ => {}
    }
    if style.is_empty() { attrs } else { format!("{attrs} style=\"{}\"", escaped(&style)) }
}

fn write_leaf(node: &Node) -> String {
    let attrs = node.attrs.clone().unwrap_or_default();
    match dressed(node.kind.name(), &attrs).filter(|_| node.kind != Kind::PageBreak) {
        Some((tag, attrs)) => format!("<{tag}{attrs}></{tag}>"),
        None => format!("<{}>", tag_of(node)),
    }
}

pub(crate) fn write(blocks: &[Arc<Node>]) -> String {
    let block = |node: &Arc<Node>| {
        let (tag, attrs) = (tag_of(node), attrs_of(node));
        let inside = match &node.body {
            Body::Leaf => return write_leaf(node),
            Body::Text(inline) if inline.is_empty() => "<br>".to_owned(),
            Body::Text(inline) if node.kind == Kind::CodeBlock => escaped(&inline.text),
            Body::Text(inline) => write_inline(inline),
            Body::Blocks(children) => write(children),
        };
        format!("<{tag}{attrs}>{inside}</{tag}>")
    };
    blocks.iter().map(block).collect()
}
