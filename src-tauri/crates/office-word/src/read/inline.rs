use super::context::Context;
use super::fields::{linked, Fields};
use super::look::RunLook;
use super::styles::Style;
use crate::json::{self, attrs, Attrs, Mark};
use crate::math::to_latex;
use crate::symbols::symbol_from_hex;
use crate::time::milliseconds;
use crate::xml::Element;
use serde_json::{Map, Value};

const TAB: &str = "    ";
const CONTAINERS: [&str; 7] = ["moveTo", "smartTag", "sdt", "sdtContent", "customXml", "bdo", "dir"];

#[derive(Clone, Debug, PartialEq)]
pub enum Piece {
    Text(String),
    Node(Value),
    Break,
    Spot,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Inline {
    pub piece: Piece,
    pub marks: Vec<Mark>,
}

impl Inline {
    pub fn is_visible(&self) -> bool {
        match &self.piece {
            Piece::Text(text) => !text.trim().is_empty(),
            Piece::Node(node) => ["image", "equation", "footnote"].contains(&json::kind(node)),
            Piece::Break | Piece::Spot => false,
        }
    }

    pub fn has_mark(&self, name: &str) -> bool {
        self.marks.iter().any(|mark| mark.name == name)
    }
}

pub fn stamp(element: &Element) -> Attrs {
    let date = element.attr("date").and_then(milliseconds).unwrap_or(0);
    attrs([("author", Value::from(element.attr("author").unwrap_or_default())), ("date", Value::from(date))])
}

pub fn alternate(element: &Element) -> Option<&Element> {
    element.child("Choice").or_else(|| element.child("Fallback"))
}

fn spaced(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut open = false;
    for letter in text.chars() {
        let space = matches!(letter, '\t' | '\r' | '\n');
        if !space || !open {
            out.push(if space { ' ' } else { letter });
        }
        open = space;
    }
    out
}

pub struct Line {
    pub out: Vec<Inline>,
    pub fields: Fields,
    base: RunLook,
}

impl Line {
    pub fn new(chain: &[&Style], context: &Context<'_>) -> Self {
        let mut base = RunLook::default();
        chain.iter().filter_map(|style| style.run.as_ref()).for_each(|run| base.apply(run, &context.styles));
        base.hidden = false;
        Self { out: Vec::new(), fields: Fields::default(), base }
    }

    pub fn push(&mut self, piece: Piece, marks: &[Mark]) {
        self.out.push(Inline { piece, marks: marks.to_vec() });
    }
}

fn run_look(run: &Element, line: &Line, context: &Context<'_>) -> RunLook {
    let mut look = line.base.clone();
    let Some(properties) = run.child("rPr") else { return look };
    for style in context.styles.chain(properties.child_attr("rStyle", "val")) {
        if let Some(own) = &style.run {
            look.apply(own, &context.styles);
        }
    }
    look.apply(properties, &context.styles);
    look
}

fn note(element: &Element, end: bool, context: &Context<'_>) -> Value {
    let notes = if end { &context.notes.end } else { &context.notes.foot };
    let text = element.attr("id").and_then(|id| notes.get(id)).cloned().unwrap_or_default();
    json::node("footnote", attrs([("text", Value::from(text)), ("kind", Value::from(if end { "end" } else { "foot" }))]), Vec::new())
}

fn hard_break() -> Piece {
    Piece::Node(json::node("hardBreak", Map::new(), Vec::new()))
}

fn run_part(node: &Element, marks: &[Mark], line: &mut Line, context: &mut Context<'_>) {
    let piece = match node.local() {
        "t" | "delText" => Piece::Text(spaced(&node.text())),
        "tab" | "ptab" => Piece::Text(TAB.to_owned()),
        "noBreakHyphen" => Piece::Text("\u{2011}".to_owned()),
        "softHyphen" => Piece::Text("\u{ad}".to_owned()),
        "cr" => hard_break(),
        "br" if node.attr("type") == Some("page") => Piece::Break,
        "br" => hard_break(),
        "sym" => match symbol_from_hex(node.attr("font").unwrap_or_default(), node.attr("char").unwrap_or_default()) {
            Some(letter) => Piece::Text(letter.into()),
            None => return,
        },
        "footnoteReference" | "endnoteReference" => Piece::Node(note(node, node.is("endnoteReference"), context)),
        "commentReference" => return context.comments.refer(node.attr("id"), &mut line.out),
        "drawing" | "object" | "pict" => return context.drawing(node, marks, line),
        "AlternateContent" => return alternate(node).into_iter().flat_map(Element::elements).for_each(|child| run_part(child, marks, line, context)),
        "ruby" => return node.child("rubyBase").into_iter().flat_map(|base| base.children("r")).for_each(|base| run(base, line, context)),
        _ => return,
    };
    if !matches!(&piece, Piece::Text(text) if text.is_empty()) {
        line.push(piece, marks);
    }
}

pub fn run(element: &Element, line: &mut Line, context: &mut Context<'_>) {
    let look = run_look(element, line, context);
    let mut marks = look.marks();
    marks.extend(context.comments.marks());
    for node in element.elements() {
        match node.local() {
            "fldChar" => line.fields.mark(node, &mut line.out, context),
            "instrText" => line.fields.instruct(&node.text()),
            _ if look.hidden => {}
            _ => run_part(node, &marks, line, context),
        }
    }
}

fn equation(element: &Element, display: bool) -> Piece {
    Piece::Node(json::node("equation", attrs([("latex", Value::from(to_latex(element))), ("display", Value::from(display))]), Vec::new()))
}

fn hyperlink(element: &Element, line: &mut Line, context: &mut Context<'_>) {
    let start = line.out.len();
    inlines(element, line, context);
    let kept: Vec<Inline> = line.out.drain(start.min(line.out.len())..).filter(|inline| inline.piece != Piece::Break).collect();
    line.out.extend(kept);
    let anchor = element.attr("anchor");
    let target = element.get("r:id").and_then(|id| context.relations.get(id)).map(|relation| relation.target.clone());
    let href = match (target, anchor) {
        (Some(target), Some(anchor)) if !target.contains('#') => format!("{target}#{anchor}"),
        (Some(target), _) => target,
        (None, Some(anchor)) => context.anchor(anchor),
        (None, None) => return,
    };
    linked(&href, start, &mut line.out);
}

fn revision(element: &Element, line: &mut Line, context: &mut Context<'_>) {
    let name = if element.is("ins") { "insertion" } else { "deletion" };
    let start = line.out.len();
    inlines(element, line, context);
    let mark = Mark::new(name, stamp(element));
    for inline in line.out.iter_mut().skip(start).filter(|inline| !matches!(inline.piece, Piece::Break | Piece::Spot)) {
        if !inline.has_mark(name) {
            inline.marks.push(mark.clone());
        }
    }
}

pub fn bookmark(name: &str) -> Piece {
    Piece::Node(json::node("bookmark", attrs([("name", Value::from(name))]), Vec::new()))
}

pub fn inlines(parent: &Element, line: &mut Line, context: &mut Context<'_>) {
    for node in parent.elements() {
        match node.local() {
            "r" => run(node, line, context),
            "bookmarkStart" => {
                if let Some(name) = node.attr("name").filter(|name| context.bookmarks.contains(*name)) {
                    line.push(bookmark(name), &[]);
                }
            }
            "commentRangeStart" => context.comments.open(node.attr("id")),
            "commentRangeEnd" => context.comments.close(node.attr("id")),
            "fldSimple" => {
                let start = line.out.len();
                inlines(node, line, context);
                linked(&context.field_href(node.attr("instr").unwrap_or_default()), start, &mut line.out);
            }
            "hyperlink" => hyperlink(node, line, context),
            "oMath" => line.push(equation(node, false), &[]),
            "oMathPara" => node.children("oMath").for_each(|math| line.push(equation(math, true), &[])),
            "ins" | "del" => revision(node, line, context),
            "AlternateContent" => alternate(node).into_iter().for_each(|branch| inlines(branch, line, context)),
            name if CONTAINERS.contains(&name) => inlines(node, line, context),
            _ => {}
        }
    }
}

pub fn to_nodes(inlines: Vec<Inline>) -> Vec<Value> {
    let mut merged: Vec<Inline> = Vec::with_capacity(inlines.len());
    for inline in inlines {
        match (&inline.piece, merged.last_mut()) {
            (Piece::Break | Piece::Spot, _) => continue,
            (Piece::Text(more), Some(Inline { piece: Piece::Text(text), marks })) if *marks == inline.marks => {
                text.push_str(more);
                continue;
            }
            _ => {}
        }
        merged.push(inline);
    }
    let value = |piece: Piece| match piece {
        Piece::Text(text) => json::text(&text),
        Piece::Node(node) => node,
        Piece::Break | Piece::Spot => Value::Null,
    };
    merged.into_iter().map(|inline| json::marked(value(inline.piece), &inline.marks)).collect()
}
