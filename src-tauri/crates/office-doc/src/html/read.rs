use super::style::{by_style, by_tag, declared, fill_of};
use super::words::{is_ordered, level_of, put_item, WordItem};
use crate::fields::Fields;
use crate::format::TextAlign;
use crate::inline::{Inline, Picture};
use crate::marks::Marks;
use crate::node::{Blocks, Kind, Node};
use crate::support::PICTURE_TYPES;
use html5ever::tendril::TendrilSink;
use html5ever::{parse_document, ParseOpts};
use markup5ever_rcdom::{Handle, NodeData, RcDom};
use serde_json::Value as Json;
use std::sync::Arc;

const DEEPEST: usize = 120;
const WIDEST_SPAN: usize = 100;
const UNSEEN: [&str; 9] = ["head", "style", "script", "title", "template", "noscript", "colgroup", "select", "textarea"];

#[derive(Clone, Default)]
struct Around {
    marks: Marks,
    align: Option<TextAlign>,
    kind: Option<Kind>,
    level: u8,
    word: Option<WordItem>,
    depth: usize,
}

#[derive(Default)]
struct Flow {
    blocks: Blocks,
    line: Inline,
    in_word_list: bool,
}

struct Reading {
    skipped: usize,
}

fn attr(node: &Handle, name: &str) -> Option<String> {
    let NodeData::Element { attrs, .. } = &node.data else { return None };
    attrs.borrow().iter().find(|attr| &*attr.name.local == name).map(|attr| attr.value.to_string())
}

fn tag(node: &Handle) -> Option<&str> {
    match &node.data {
        NodeData::Element { name, .. } => Some(&name.local),
        _ => None,
    }
}

fn is_marker(node: &Handle) -> bool {
    attr(node, "style").is_some_and(|style| declared(&style, "mso-list").is_some_and(|value| value.eq_ignore_ascii_case("ignore")))
}

fn raw_text(node: &Handle) -> String {
    let mut text = String::new();
    let mut waiting = vec![node.clone()];
    while let Some(node) = waiting.pop() {
        match &node.data {
            NodeData::Text { contents } => text.push_str(&contents.borrow()),
            NodeData::Element { name, .. } if &*name.local == "br" => text.push('\n'),
            _ => waiting.extend(node.children.borrow().iter().rev().cloned()),
        }
    }
    text
}

fn marker_of(node: &Handle, depth: usize) -> Option<String> {
    if is_marker(node) {
        return Some(raw_text(node));
    }
    if depth > DEEPEST {
        return None;
    }
    node.children.borrow().iter().find_map(|child| marker_of(child, depth + 1))
}

fn align_of(node: &Handle, style: &str) -> Option<TextAlign> {
    declared(style, "text-align").map(str::to_owned).or_else(|| attr(node, "align")).and_then(|name| TextAlign::parse(&name.to_lowercase()))
}

impl Around {
    fn entering(&self, node: &Handle, tag: &str) -> Self {
        let style = attr(node, "style").unwrap_or_default();
        let marks = by_tag(&self.marks, tag, |name| attr(node, name));
        let is_block = is_block(tag);
        let marks = if is_block && fill_of(&style).is_some() { by_style(marks, &style).highlighted(None) } else { by_style(marks, &style) };
        let align = if is_block { align_of(node, &style).or(self.align) } else { self.align };
        Self { marks, align, depth: self.depth + 1, ..self.clone() }
    }

    fn block(&self, line: Inline) -> Arc<Node> {
        let mut node = Node::clone(&Node::text(self.kind.unwrap_or(Kind::Paragraph), line));
        if node.kind == Kind::Heading {
            node.set("level", &Json::from(self.level));
        }
        if let Some(align) = self.align {
            node.set("textAlign", &align.name().into());
        }
        Arc::new(node)
    }
}

fn is_block(tag: &str) -> bool {
    matches!(tag, "html" | "body" | "p" | "div" | "section" | "article" | "header" | "footer" | "main" | "aside" | "nav" | "address" | "figure" | "figcaption" | "center" | "form" | "fieldset" | "dl" | "dt" | "dd" | "details" | "summary" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "td" | "th" | "caption")
}

impl Flow {
    fn put_text(&mut self, text: &str, marks: &Marks) {
        let mut plain = String::with_capacity(text.len());
        let mut after_space = self.line.text.is_empty() || self.line.text.ends_with([' ', '\n']);
        for letter in text.chars() {
            let blank = matches!(letter, ' ' | '\t' | '\n' | '\r' | '\u{c}');
            if blank && after_space || letter.is_control() && !blank || letter == crate::inline::OBJECT {
                continue;
            }
            plain.push(if blank { ' ' } else { letter });
            after_space = blank;
        }
        self.line.append(Inline::plain(&plain, marks.clone()));
    }

    fn end_line(&mut self, around: &Around, keep_empty: bool) {
        let mut line = std::mem::take(&mut self.line);
        while line.text.ends_with([' ', '\n']) {
            line.split_off(line.len() - 1);
        }
        if line.text == "\u{a0}" {
            line = Inline::default();
        } else if line.is_empty() && !keep_empty {
            return;
        }
        let block = around.block(line);
        match around.word {
            Some(item) => put_item(&mut self.blocks, item, block, self.in_word_list),
            None => self.blocks.push(block),
        }
        self.in_word_list = around.word.is_some();
    }

    fn put_block(&mut self, around: &Around, block: Arc<Node>) {
        self.end_line(around, false);
        self.in_word_list = false;
        self.blocks.push(block);
    }
}

impl Reading {
    fn inside(&mut self, node: &Handle, around: &Around) -> Blocks {
        let mut flow = Flow::default();
        self.children(node, around, &mut flow);
        flow.end_line(around, false);
        flow.blocks
    }

    fn children(&mut self, node: &Handle, around: &Around, flow: &mut Flow) {
        for child in node.children.borrow().iter() {
            match &child.data {
                NodeData::Text { contents } => flow.put_text(&contents.borrow(), &around.marks),
                NodeData::Element { .. } if around.depth < DEEPEST => self.element(child, around, flow),
                NodeData::Element { .. } => flow.put_text(&raw_text(child), &around.marks),
                _ => {}
            }
        }
    }

    fn element(&mut self, node: &Handle, around: &Around, flow: &mut Flow) {
        let Some(tag) = tag(node).filter(|tag| !UNSEEN.contains(tag) && !is_marker(node)) else { return };
        let mut inner = around.entering(node, tag);
        match tag {
            "br" => flow.line.append(Inline::line_break(around.marks.clone())),
            "hr" => flow.put_block(around, Node::leaf(Kind::Rule)),
            "img" => self.image(node, flow),
            "pre" => flow.put_block(around, Node::text(Kind::CodeBlock, Inline::plain(raw_text(node).replace("\r\n", "\n").trim_matches('\n'), Marks::default()))),
            "ul" | "ol" => {
                let list = self.list(node, &inner, tag == "ol");
                flow.put_block(around, list);
            }
            "table" => {
                if let Some(table) = self.table(node, &inner) {
                    flow.put_block(around, table);
                }
            }
            "blockquote" => {
                let blocks = self.inside(node, &inner);
                if !blocks.is_empty() {
                    flow.put_block(around, Node::group(Kind::Quote, blocks));
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                (inner.kind, inner.level) = (Some(Kind::Heading), tag.as_bytes()[1] - b'0');
                self.block(node, around, &inner, flow);
            }
            _ if is_block(tag) => {
                let style = attr(node, "style").unwrap_or_default();
                if let Some(level) = level_of(&style) {
                    inner.word = marker_of(node, 0).map(|marker| WordItem { level, ordered: is_ordered(&marker) });
                }
                self.block(node, around, &inner, flow);
            }
            _ => self.children(node, &inner, flow),
        }
    }

    fn block(&mut self, node: &Handle, around: &Around, inner: &Around, flow: &mut Flow) {
        flow.end_line(around, false);
        let before = flow.blocks.len();
        self.children(node, inner, flow);
        let is_line = matches!(tag(node), Some("p")) && flow.blocks.len() == before && inner.word.is_none();
        flow.end_line(inner, is_line);
    }

    fn image(&mut self, node: &Handle, flow: &mut Flow) {
        let source = attr(node, "src").unwrap_or_default();
        if !PICTURE_TYPES.iter().any(|kind| source.starts_with(kind)) {
            self.skipped += 1;
            return;
        }
        let mut attrs = Fields::from([("src", source.into()), ("alt", attr(node, "alt").unwrap_or_default().into())]);
        if let Some(width) = attr(node, "width").and_then(|width| width.parse::<f64>().ok()).filter(|width| *width >= 1.0) {
            attrs.set("width", &Json::from(width.round() as i64));
        }
        flow.line.append(Inline::image(Arc::new(Picture { attrs })));
    }

    fn list(&mut self, node: &Handle, around: &Around, ordered: bool) -> Arc<Node> {
        let mut items = Blocks::new();
        for child in node.children.borrow().iter() {
            let Some(name) = tag(child) else { continue };
            let inner = around.entering(child, name);
            if matches!(name, "ul" | "ol") && !items.is_empty() && inner.depth < DEEPEST {
                let nested = self.list(child, &inner, name == "ol");
                let last = items.len() - 1;
                if let Some(children) = Arc::make_mut(&mut items[last]).children_mut() {
                    children.push(nested);
                }
                continue;
            }
            let mut blocks = self.inside(child, &inner);
            if blocks.first().is_none_or(|first| first.kind != Kind::Paragraph) {
                blocks.insert(0, Node::paragraph());
            }
            items.push(Node::group(Kind::ListItem, blocks));
        }
        if items.is_empty() {
            items.push(Node::group(Kind::ListItem, vec![Node::paragraph()]));
        }
        let list = Node::group(if ordered { Kind::OrderedList } else { Kind::BulletList }, items);
        match attr(node, "start").and_then(|start| start.parse::<i64>().ok()).filter(|start| ordered && *start != 1) {
            Some(start) => list.with(Fields::from([("start", start.into())])),
            None => list,
        }
    }

    fn table(&mut self, node: &Handle, around: &Around) -> Option<Arc<Node>> {
        let mut rows = Blocks::new();
        for part in node.children.borrow().iter() {
            match tag(part) {
                Some("tr") => rows.extend(self.row(part, around)),
                Some("tbody" | "thead" | "tfoot") => {
                    for row in part.children.borrow().iter().filter(|row| tag(row) == Some("tr")) {
                        rows.extend(self.row(row, around));
                    }
                }
                _ => {}
            }
        }
        (!rows.is_empty()).then(|| Node::group(Kind::Table, rows))
    }

    fn row(&mut self, row: &Handle, around: &Around) -> Option<Arc<Node>> {
        let mut cells = Blocks::new();
        for cell in row.children.borrow().iter() {
            let Some(name @ ("td" | "th")) = tag(cell) else { continue };
            let inner = Around { kind: None, word: None, ..around.entering(cell, name) };
            let mut blocks = self.inside(cell, &inner);
            if blocks.is_empty() {
                blocks.push(Node::paragraph());
            }
            let span = |key: &str| Json::from(attr(cell, key).and_then(|span| span.parse::<usize>().ok()).unwrap_or(1).clamp(1, WIDEST_SPAN));
            let mut attrs = Fields::from([("colspan", span("colspan")), ("rowspan", span("rowspan")), ("colwidth", Json::Null)]);
            let style = attr(cell, "style").unwrap_or_default();
            if let Some(fill) = fill_of(&style).map(str::to_owned).or_else(|| attr(cell, "bgcolor")) {
                attrs.set("backgroundColor", &fill.into());
            }
            cells.push(Node::group(if name == "th" { Kind::HeaderCell } else { Kind::Cell }, blocks).with(attrs));
        }
        (!cells.is_empty()).then(|| Node::group(Kind::Row, cells))
    }
}

pub(crate) fn read(html: &str) -> (Blocks, usize) {
    let start = html.trim_start().trim_start_matches("<!--StartFragment-->").trim_start().to_lowercase();
    let orphan = ["<tr", "<td", "<th>", "<th ", "<col", "<tbody", "<thead"].iter().any(|tag| start.starts_with(tag));
    let whole = if orphan { format!("<table>{html}</table>") } else { html.to_owned() };
    let dom = parse_document(RcDom::default(), ParseOpts::default()).one(whole.trim_end_matches('\0'));
    let mut reading = Reading { skipped: 0 };
    let blocks = reading.inside(&dom.document, &Around::default());
    (blocks, reading.skipped)
}
