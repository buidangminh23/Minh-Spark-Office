use crate::document::{Document, StepKind};
use crate::fields::Fields;
use crate::inline::{Inline, Piece, BREAK, OBJECT};
use crate::lists::ListKind;
use crate::marks::{MarkKind, Marks};
use crate::node::{Attrs, Body, Kind, Node};
use crate::tree::{self, Path};
use crate::typing::become_paragraph;
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlockStyle {
    Paragraph,
    Heading(u8),
    Named(String),
    Code,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
    Justify,
}

impl TextAlign {
    pub fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Justify => "justify",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        [Self::Left, Self::Center, Self::Right, Self::Justify].into_iter().find(|align| align.name() == name)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Format {
    pub marks: Marks,
    pub style: BlockStyle,
    pub align: Option<TextAlign>,
    pub line_height: Option<f64>,
    pub space_before: Option<f64>,
    pub space_after: Option<f64>,
    pub indent: u32,
    pub list: Option<ListKind>,
    pub quoted: bool,
    pub in_table: bool,
}

impl Format {
    pub fn has(&self, kind: MarkKind) -> bool {
        self.marks.has(kind)
    }

    pub fn font(&self) -> Option<String> {
        self.marks.attr(MarkKind::TextStyle, "fontFamily")
    }

    pub fn size(&self) -> Option<f64> {
        self.marks.attr(MarkKind::TextStyle, "fontSize").and_then(|size| crate::look::points(&size))
    }

    pub fn color(&self) -> Option<String> {
        self.marks.attr(MarkKind::TextStyle, "color")
    }
}

fn style_of(node: &Node) -> BlockStyle {
    match (node.kind, node.word("styleId")) {
        (Kind::CodeBlock, _) => BlockStyle::Code,
        (_, Some(id)) => BlockStyle::Named(id),
        (Kind::Heading, None) => BlockStyle::Heading(node.level()),
        _ => BlockStyle::Paragraph,
    }
}

fn as_code(inline: &Inline) -> Inline {
    Inline::plain(&inline.text.replace(OBJECT, ""), Marks::default())
}

fn from_code(inline: &Inline) -> Inline {
    let mut whole = Inline::default();
    for (range, run) in inline.ranges() {
        if run.piece != Piece::Text || !inline.text[range.clone()].contains(BREAK) {
            whole.append(inline.slice(range));
            continue;
        }
        for (index, line) in inline.text[range].split(BREAK).enumerate() {
            if index > 0 {
                whole.append(Inline::line_break(run.marks.clone()));
            }
            whole.append(Inline::plain(line, run.marks.clone()));
        }
    }
    whole
}

pub(crate) fn suited(inline: Inline, kind: Kind) -> Inline {
    if kind == Kind::CodeBlock { as_code(&inline) } else { from_code(&inline) }
}

pub(crate) fn restyled(node: &mut Node, style: &BlockStyle) {
    let Body::Text(inline) = &mut node.body else { return };
    let has_image = inline.runs.iter().any(|run| matches!(run.piece, Piece::Image(_) | Piece::Atom(_)));
    match (node.kind == Kind::CodeBlock, *style == BlockStyle::Code) {
        (false, true) if has_image => return,
        (false, true) => *inline = as_code(inline),
        (true, false) => *inline = from_code(inline),
        _ => {}
    }
    let label = node.word("numberLabel");
    become_paragraph(node);
    node.set("styleId", &Json::Null);
    match style {
        BlockStyle::Paragraph => {}
        BlockStyle::Named(id) => node.set("styleId", &id.as_str().into()),
        BlockStyle::Code => {
            node.kind = Kind::CodeBlock;
            node.attrs = None;
        }
        BlockStyle::Heading(level) => {
            node.kind = Kind::Heading;
            node.set("level", &Json::from(*level));
            node.set("numberLabel", &label.map_or(Json::Null, Json::from));
        }
    }
}

impl Document {
    pub(crate) fn covered_ranges(&self) -> Vec<(Path, Range<usize>)> {
        self.covered_leaves().into_iter().filter(|(_, node, _)| node.inline().is_some()).map(|(path, _, range)| (path, range)).collect()
    }

    pub(crate) fn restyle(&mut self, change: impl Fn(&Marks) -> Marks) {
        if self.selection.is_empty() {
            self.pending = Some(change(&self.typing_marks()));
            return;
        }
        let author = self.tracking.clone();
        let change = |marks: &Marks| {
            let next = change(marks);
            match author.as_deref().filter(|_| !marks.has(MarkKind::Insertion)) {
                Some(name) => next.noted(marks, name),
                None => next,
            }
        };
        self.transact(StepKind::Other, |document| {
            for (path, range) in document.covered_ranges().into_iter().filter(|(_, range)| !range.is_empty()) {
                document.edit_leaf(&path, |node| {
                    if node.kind == Kind::CodeBlock {
                        return;
                    }
                    if let Some(inline) = node.inline_mut() {
                        inline.restyle(range, &change);
                    }
                });
            }
        });
    }

    fn is_marked(&self, kind: MarkKind) -> bool {
        if self.selection.is_empty() {
            return self.typing_marks().has(kind);
        }
        let ranges: Vec<_> = self.covered_ranges().into_iter().filter(|(_, range)| !range.is_empty()).collect();
        let marked = |(path, wanted): &(Path, Range<usize>)| {
            let Some(inline) = tree::node_at(&self.blocks, path).and_then(|node| node.inline()) else { return true };
            let touched = |range: &Range<usize>| range.start < wanted.end && wanted.start < range.end;
            inline.ranges().filter(|(range, _)| touched(range)).all(|(_, run)| run.marks.has(kind))
        };
        !ranges.is_empty() && ranges.iter().all(marked)
    }

    pub fn toggle(&mut self, kind: MarkKind) {
        let on = !self.is_marked(kind);
        self.restyle(|marks| if on { marks.with(kind, None) } else { marks.without(kind) });
    }

    pub(crate) fn set_text_style(&mut self, key: &str, value: Option<&str>) {
        let value = value.map_or(Json::Null, Json::from);
        self.restyle(|marks| marks.styled(key, &value));
    }

    pub fn set_font(&mut self, family: Option<&str>) {
        self.set_text_style("fontFamily", family);
    }

    pub fn set_font_size(&mut self, points: Option<f64>) {
        self.set_text_style("fontSize", points.map(|points| format!("{points}pt")).as_deref());
    }

    pub fn set_color(&mut self, color: Option<&str>) {
        self.set_text_style("color", color);
    }

    pub fn set_highlight(&mut self, color: Option<&str>) {
        self.restyle(|marks| marks.highlighted(color));
    }

    pub fn set_link(&mut self, address: &str) {
        let attrs: Attrs = Some(Arc::new(Fields::from([("href", address.into())])));
        if self.selection.is_empty() {
            let marks = self.typing_marks().with(MarkKind::Link, attrs);
            return self.transact(StepKind::Other, |document| document.insert_inline(Inline::plain(address, marks)));
        }
        self.restyle(|marks| marks.with(MarkKind::Link, attrs.clone()));
    }

    pub fn clear_format(&mut self) {
        self.restyle(Marks::cleared);
    }

    pub(crate) fn format_blocks(&mut self, change: impl Fn(&mut Node)) {
        self.transact(StepKind::Other, |document| {
            for path in document.covered() {
                document.edit_leaf(&path, &change);
            }
        });
    }

    pub fn set_align(&mut self, align: TextAlign) {
        self.format_blocks(|node| node.set("textAlign", &align.name().into()));
    }

    pub fn set_line_height(&mut self, lines: Option<f64>) {
        self.format_blocks(|node| node.set("lineHeight", &lines.map_or(Json::Null, Json::from)));
    }

    pub fn set_spacing(&mut self, before: Option<f64>, after: Option<f64>) {
        self.format_blocks(|node| {
            node.set("spaceBefore", &before.map_or(Json::Null, Json::from));
            node.set("spaceAfter", &after.map_or(Json::Null, Json::from));
        });
    }

    pub fn set_block_style(&mut self, style: &BlockStyle) {
        self.transact(StepKind::Other, |document| {
            if matches!(style, BlockStyle::Heading(_) | BlockStyle::Code) {
                while document.lift() {}
            }
            for path in document.covered() {
                document.edit_leaf(&path, |node| restyled(node, style));
            }
        });
    }

    pub fn format(&self) -> Option<Format> {
        let (start, _) = self.selection.ordered();
        let node = tree::node_at(&self.blocks, &start.path)?;
        let inside = |wanted: fn(Kind) -> bool| tree::enclosing(&self.blocks, &start.path, wanted).is_some();
        Some(Format {
            marks: self.typing_marks(),
            style: style_of(node),
            align: node.word("textAlign").and_then(|name| TextAlign::parse(&name)),
            line_height: node.number("lineHeight"),
            space_before: node.number("spaceBefore"),
            space_after: node.number("spaceAfter"),
            indent: node.number("indent").unwrap_or(0.0) as u32,
            list: self.list_kind(),
            quoted: inside(|kind| kind == Kind::Quote),
            in_table: inside(Kind::is_cell),
        })
    }
}
