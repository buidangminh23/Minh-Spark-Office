use super::attributes::{attr, leading_number, tag, Attrs, Element};
use super::rules::{find_tag, meaning, text_style, Meaning};
use super::schema::{excludes, filler, is_inline, is_leaf, is_text_block, rank, wrapping};
use super::style::declared;
use html5ever::tendril::TendrilSink;
use html5ever::{parse_document, ParseOpts};
use markup5ever_rcdom::{Handle, NodeData, RcDom};
use serde_json::{json, Map, Value as Json};

const DEEPEST: usize = 240;
const SOLID_COST: usize = 2;
const LONE_LINE: [&str; 2] = ["\n", "\n  "];
const BLOCK_TAGS: [&str; 33] = [
    "address", "article", "aside", "blockquote", "body", "canvas", "dd", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "noscript", "ol",
    "output", "p", "pre", "section", "table", "tfoot", "ul",
];

#[derive(Clone, PartialEq)]
struct Mark {
    name: &'static str,
    attrs: Attrs,
}

struct Open {
    id: usize,
    name: &'static str,
    attrs: Attrs,
    content: Vec<Json>,
    started: bool,
    solid: bool,
}

#[derive(Clone)]
struct Around {
    marks: Vec<Mark>,
    style: Option<String>,
    depth: usize,
}

struct Parser {
    stack: Vec<Open>,
    open: usize,
    opened: usize,
    columns: Vec<Vec<Option<i64>>>,
    too_deep: bool,
}

fn finished(open: Open) -> Json {
    let mut node = Map::from_iter([("type".to_owned(), Json::from(open.name))]);
    if !open.attrs.is_empty() {
        node.insert("attrs".to_owned(), Json::Object(open.attrs));
    }
    let mut content = open.content;
    if !open.started {
        content.extend(filler(open.name).map(|name| finished(Open { id: 0, name, attrs: Attrs::new(), content: Vec::new(), started: false, solid: false })));
    }
    if !content.is_empty() {
        node.insert("content".to_owned(), content.into());
    }
    Json::Object(node)
}

fn with_mark(set: Vec<Mark>, mark: Mark) -> Vec<Mark> {
    if set.contains(&mark) || set.iter().any(|other| !excludes(mark.name, other.name) && excludes(other.name, mark.name)) {
        return set;
    }
    let mut kept: Vec<Mark> = set.into_iter().filter(|other| !excludes(mark.name, other.name)).collect();
    let at = kept.iter().position(|other| rank(other.name) > rank(mark.name)).unwrap_or(kept.len());
    kept.insert(at, mark);
    kept
}

fn marks_json(marks: &[Mark]) -> Json {
    let sorted = marks.iter().fold(Vec::new(), |set, mark| with_mark(set, mark.clone()));
    sorted.into_iter().map(|mark| if mark.attrs.is_empty() { json!({"type": mark.name}) } else { json!({"type": mark.name, "attrs": mark.attrs}) }).collect()
}

fn is_heavy(weight: &str) -> bool {
    matches!(weight, "bold" | "bolder") || weight.len() >= 3 && weight.parse::<u32>().is_ok_and(|weight| weight >= 500)
}

fn styled(mut marks: Vec<Mark>, style: &str) -> Vec<Mark> {
    let mut add = |name| marks.push(Mark { name, attrs: Attrs::new() });
    match declared(style, "vertical-align") {
        Some("sub") => add("subscript"),
        Some("super") => add("superscript"),
        _ => {}
    }
    let lines = declared(style, "text-decoration").or_else(|| declared(style, "text-decoration-line")).unwrap_or_default();
    if lines.contains("line-through") {
        add("strike");
    }
    if lines.contains("underline") {
        add("underline");
    }
    match declared(style, "font-weight") {
        Some("400") => marks.retain(|mark| mark.name != "bold"),
        Some(weight) if is_heavy(weight) => marks.push(Mark { name: "bold", attrs: Attrs::new() }),
        _ => {}
    }
    match declared(style, "font-style") {
        Some("normal") => marks.retain(|mark| mark.name != "italic"),
        Some("italic") => marks.push(Mark { name: "italic", attrs: Attrs::new() }),
        _ => {}
    }
    marks
}

fn is_list(node: &Handle) -> bool {
    matches!(tag(node), Some("ul" | "ol"))
}

fn adopt_nested_lists(list: &Handle) {
    let children = std::mem::take(&mut *list.children.borrow_mut());
    let mut kept: Vec<Handle> = Vec::with_capacity(children.len());
    let mut item: Option<Handle> = None;
    for child in children {
        match item.as_ref().filter(|_| is_list(&child)) {
            Some(item) => item.children.borrow_mut().push(child),
            None => {
                if let Some(name) = tag(&child) {
                    item = (name == "li").then(|| child.clone());
                }
                kept.push(child);
            }
        }
    }
    *list.children.borrow_mut() = kept;
}

fn frame_of(node: &Handle, name: &str) -> Handle {
    let children = node.children.borrow();
    let inside = match name {
        "taskItem" => find_tag(node, "div"),
        "textBox" | "shapeGroup" => children.iter().find(|child| attr(child, "data-shape-text").is_some()).cloned(),
        _ => None,
    };
    inside.unwrap_or_else(|| node.clone())
}

fn columns_of(table: &Handle) -> Vec<Option<i64>> {
    let group = find_tag(table, "colgroup");
    let widths = |group: Handle| group.children.borrow().iter().filter(|child| tag(child) == Some("col")).map(|col| attr(col, "width").and_then(|width| leading_number(&width)).map(|width| width as i64)).collect();
    group.map(widths).unwrap_or_default()
}

fn joined(last: Option<&mut Json>, next: &Json) -> bool {
    let Some(last) = last.filter(|last| last["type"] == "text" && next["type"] == "text" && last.get("marks") == next.get("marks")) else { return false };
    if let (Some(Json::String(text)), Some(more)) = (last.get_mut("text"), next["text"].as_str()) {
        text.push_str(more);
    }
    true
}

impl Parser {
    fn new() -> Self {
        let doc = Open { id: 0, name: "doc", attrs: Attrs::new(), content: Vec::new(), started: false, solid: true };
        Self { stack: vec![doc], open: 0, opened: 0, columns: Vec::new(), too_deep: false }
    }

    fn close_extra(&mut self) {
        while self.stack.len() > self.open + 1 {
            let Some(last) = self.stack.pop() else { return };
            let node = finished(last);
            if let Some(parent) = self.stack.last_mut() {
                parent.content.push(node);
            }
        }
    }

    fn return_to(&mut self, id: usize) -> bool {
        let found = self.stack[..=self.open].iter().rposition(|open| open.id == id);
        self.open = found.unwrap_or(self.open);
        found.is_some()
    }

    fn enter(&mut self, name: &'static str, attrs: Attrs, solid: bool) {
        self.close_extra();
        self.stack[self.open].started = true;
        self.opened += 1;
        self.stack.push(Open { id: self.opened, name, attrs, content: Vec::new(), started: false, solid });
        self.open += 1;
    }

    fn find_place(&mut self, child: &str, cautious: bool) -> bool {
        let mut best: Option<(usize, Vec<&'static str>)> = None;
        let mut cost = 0;
        for depth in (0..=self.open).rev() {
            let open = &self.stack[depth];
            let route = wrapping(open.name, open.started, child).filter(|route| best.as_ref().is_none_or(|best| best.1.len() > route.len() + cost));
            if let Some(route) = route {
                let is_direct = route.is_empty();
                best = Some((depth, route));
                if is_direct {
                    break;
                }
            }
            if open.solid {
                if cautious {
                    break;
                }
                cost += SOLID_COST;
            }
        }
        let Some((depth, route)) = best else { return false };
        self.open = depth;
        route.into_iter().for_each(|name| self.enter(name, Attrs::new(), false));
        true
    }

    fn insert(&mut self, mut node: Json, marks: &[Mark], cautious: bool) -> bool {
        let name = node["type"].as_str().unwrap_or_default().to_owned();
        if !self.find_place(&name, cautious) {
            return false;
        }
        self.close_extra();
        let top = &mut self.stack[self.open];
        if !marks.is_empty() && is_inline(&name) && top.name != "codeBlock" {
            node["marks"] = marks_json(marks);
        }
        top.started = true;
        if !joined(top.content.last_mut(), &node) {
            top.content.push(node);
        }
        true
    }

    fn text(&mut self, text: &str, marks: &[Mark]) {
        let top = &self.stack[self.open];
        let is_blank = |text: &str| text.trim().is_empty();
        if top.name == "codeBlock" {
            let text = text.replace("\r\n", "\n").replace('\r', "\n");
            if !text.is_empty() {
                self.insert(json!({"type": "text", "text": text}), marks, is_blank(&text));
            }
            return;
        }
        if !is_text_block(top.name) && text.chars().all(|letter| matches!(letter, ' ' | '\t' | '\r' | '\n' | '\u{c}')) {
            return;
        }
        let breaks = wrapping(top.name, top.started, "hardBreak").is_some();
        for (index, line) in text.replace("\r\n", "\n").split(['\n', '\r']).enumerate() {
            if index > 0 {
                self.insert(if breaks { json!({"type": "hardBreak"}) } else { json!({"type": "text", "text": " "}) }, marks, true);
            }
            if !line.is_empty() {
                self.insert(json!({"type": "text", "text": line}), marks, is_blank(line));
            }
        }
    }

    fn children(&mut self, node: &Handle, around: &Around) {
        let children = node.children.borrow();
        let mut column = 0;
        for child in children.iter() {
            match &child.data {
                NodeData::Text { contents } => {
                    let contents = contents.borrow();
                    if !LONE_LINE.contains(&&**contents) {
                        self.text(&contents, &around.marks);
                    }
                }
                NodeData::Element { .. } if around.depth < DEEPEST => {
                    self.element(child, around, column);
                    column += 1;
                }
                NodeData::Element { .. } => self.too_deep = true,
                _ => {}
            }
        }
    }

    fn element(&mut self, node: &Handle, around: &Around, column: usize) {
        let Some(name) = tag(node) else { return };
        if is_list(node) {
            adopt_nested_lists(node);
        }
        let own = attr(node, "style");
        let style = match around.style.as_ref().filter(|_| name == "span") {
            Some(outer) => Some(format!("{outer};{}", own.unwrap_or_default())),
            None => own,
        };
        let element = Element { node, tag: name, style: style.unwrap_or_default() };
        let mut inner = Around { marks: styled(around.marks.clone(), &element.style), style: around.style.clone(), depth: around.depth + 1 };
        if let Some(attrs) = text_style(&element) {
            inner.style = Some(element.style.clone());
            inner.marks.push(Mark { name: "textStyle", attrs });
        }
        match meaning(&element) {
            Meaning::Skipped => {}
            Meaning::Mark(name, attrs) => {
                inner.marks.push(Mark { name, attrs });
                self.children(node, &inner);
            }
            Meaning::Node(name, attrs) if is_leaf(name) => {
                self.insert(json!({"type": name, "attrs": attrs}), &inner.marks, element.tag == "br");
            }
            Meaning::Node(name, attrs) => self.group(node, (name, attrs), &inner, column),
            Meaning::Unknown => self.unknown(node, name, &inner),
        }
    }

    fn unknown(&mut self, node: &Handle, name: &str, inner: &Around) {
        let is_block = BLOCK_TAGS.contains(&name);
        if is_block && is_text_block(self.stack[self.open].name) && self.stack[self.open].started && self.open > 0 {
            self.open -= 1;
        }
        let top = self.stack[self.open].id;
        self.children(node, inner);
        if is_block {
            self.return_to(top);
        }
    }

    fn group(&mut self, node: &Handle, (name, mut attrs): (&'static str, Attrs), inner: &Around, column: usize) {
        if name == "table" {
            self.columns.push(columns_of(node));
        }
        if matches!(name, "tableCell" | "tableHeader") && !attrs.contains_key("colwidth") {
            if let Some(width) = self.columns.last().and_then(|columns| columns.get(column).copied().flatten()) {
                attrs.insert("colwidth".to_owned(), json!([width]));
            }
        }
        let entered = self.find_place(name, false);
        if entered {
            self.enter(name, attrs, true);
        }
        let start = self.stack[self.open].id;
        self.children(&frame_of(node, name), inner);
        if entered && self.return_to(start) {
            self.open -= 1;
        }
        if name == "table" {
            self.columns.pop();
        }
    }
}

pub(crate) fn document_of(html: &str) -> Option<Json> {
    let dom = parse_document(RcDom::default(), ParseOpts::default()).one(format!("<body>{html}</body>"));
    let mut parser = Parser::new();
    let body = find_tag(&dom.document, "body")?;
    parser.children(&body, &Around { marks: Vec::new(), style: None, depth: 0 });
    if parser.too_deep {
        return None;
    }
    parser.open = 0;
    parser.close_extra();
    parser.stack.pop().map(finished)
}
