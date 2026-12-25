use super::attrs::{mark, Attrs};
use super::build::{paragraph, plain_run, shaded, twips, valued};
use super::frame::Frame;
use super::order::{put, PARAGRAPH};
use super::Writer;
use crate::json::{content, kind};
use crate::units::{LINE_UNITS, TWIPS_PER_PT};
use crate::xml::Element;
use serde_json::Value;

const INDENT: f64 = 720.0;
const QUOTE_INDENT: i64 = 567;
const QUOTE_COLOR: &str = "BCC6DC";
const QUOTE_SIZE: i64 = 18;
const QUOTE_SPACE: i64 = 12;
const BORDER_COLOR: &str = "334155";
const EIGHTHS_PER_PX: f64 = 6.0;
const LEAST_BORDER: i64 = 2;
const BORDER_SPACE: i64 = 4;
const SIDES: [&str; 4] = ["top", "left", "bottom", "right"];
const HEADINGS: f64 = 6.0;
const STYLED: [&str; 3] = ["title", "subtitle", "quote"];
const INLINE_ONLY: [&str; 1] = ["wordShape"];

#[derive(Debug, Default)]
pub struct Lead<'a> {
    pub numbers: Option<Element>,
    pub mark: &'static str,
    pub left: Option<i64>,
    pub before: Vec<&'a Value>,
    pub after: &'a [Value],
}

fn attached(node: &Value) -> Option<String> {
    let shape: Value = serde_json::from_str(Attrs::of(node).shown("wordShape")?).ok()?;
    shape["place"]["attach"].as_str().map(str::to_owned)
}

pub fn is_hosted(node: &Value, side: &str) -> bool {
    ["textBox", "shapeGroup"].contains(&kind(node)) && attached(node).as_deref() == Some(side)
}

pub fn trailing(nodes: &[Value]) -> usize {
    nodes.iter().take_while(|node| is_hosted(node, "prev")).count()
}

pub fn alignment(value: &str) -> Option<&'static str> {
    [("left", "left"), ("center", "center"), ("right", "right"), ("justify", "both")].into_iter().find(|entry| entry.0 == value).map(|entry| entry.1)
}

fn spacing(attrs: Attrs<'_>) -> Option<Element> {
    let entries = [("w:before", attrs.given("spaceBefore").map(|points| points * TWIPS_PER_PT)), ("w:after", attrs.given("spaceAfter").map(|points| points * TWIPS_PER_PT))];
    let mut out = Element::new("w:spacing");
    for (name, value) in entries {
        if let Some(value) = value.filter(|value| *value >= 0.0) {
            out.set(name, (value.round() as i64).to_string());
        }
    }
    if let Some(line) = attrs.given("lineHeight").filter(|line| *line > 0.0) {
        out.set("w:line", ((line * LINE_UNITS).round() as i64).to_string());
        out.set("w:lineRule", "auto");
    }
    (!out.attrs.is_empty()).then_some(out)
}

fn indent(attrs: Attrs<'_>, base: i64) -> Option<Element> {
    let mut out = Element::new("w:ind");
    let left = (attrs.number("indent") * INDENT).round() as i64 + base;
    let first = twips(attrs.number("firstLine"));
    let entries = [("w:left", left), ("w:right", twips(attrs.number("indentRight"))), (if first < 0 { "w:hanging" } else { "w:firstLine" }, first.abs())];
    for (name, value) in entries.into_iter().filter(|entry| entry.1 != 0) {
        out.set(name, value.to_string());
    }
    (!out.attrs.is_empty()).then_some(out)
}

pub fn ruled(name: &str, style: &str, look: (i64, i64, &str)) -> Element {
    valued(name, style).with("w:sz", look.0.to_string()).with("w:space", look.1.to_string()).with("w:color", look.2)
}

fn borders(attrs: Attrs<'_>, quote: bool) -> Option<Element> {
    let Some(sides) = attrs.shown("borderSides") else {
        return quote.then(|| Element::new("w:pBdr").holding(ruled("w:left", "single", (QUOTE_SIZE, QUOTE_SPACE, QUOTE_COLOR))));
    };
    let style = match attrs.text("borderStyle") {
        style @ ("double" | "dashed" | "dotted") => style,
        _ => "single",
    };
    let size = ((attrs.given("borderWidth").unwrap_or(1.0) * EIGHTHS_PER_PX).round() as i64).max(LEAST_BORDER);
    let color = attrs.color("borderColor").unwrap_or_else(|| BORDER_COLOR.to_owned());
    let on = |side: &&str| sides == "box" || sides.split([',', ' ']).any(|own| own == *side);
    let lines: Vec<Element> = SIDES.iter().filter(|side| on(side)).map(|side| ruled(&format!("w:{side}"), style, (size, BORDER_SPACE, &color))).collect();
    (!lines.is_empty()).then(|| Element::new("w:pBdr").holding_all(lines))
}

pub fn paragraph_look(attrs: Attrs<'_>, base: i64, quote: bool) -> Element {
    let mut look = Element::new("w:pPr");
    let mut set = |element: Option<Element>| element.into_iter().for_each(|element| put(&mut look, element, PARAGRAPH));
    let own_border = attrs.shown("borderSides").is_some();
    set(spacing(attrs));
    set(indent(attrs, if quote && !own_border { base + QUOTE_INDENT } else { base }));
    set(borders(attrs, quote));
    set(alignment(attrs.text("textAlign")).map(|align| valued("w:jc", align)));
    set(attrs.color("shading").map(|fill| shaded(&fill)));
    for (name, element) in [("keepNext", "w:keepNext"), ("pageBreakBefore", "w:pageBreakBefore"), ("noLineNumbers", "w:suppressLineNumbers")] {
        set(attrs.flag(name).then(|| Element::new(element)));
    }
    look
}

fn only_image(node: &Value) -> Option<Attrs<'_>> {
    let [only] = content(node) else { return None };
    (kind(only) == "image").then(|| Attrs::of(only))
}

impl Writer<'_> {
    fn style_of(&mut self, node: &Value, quote: bool) -> Option<String> {
        if kind(node) == "heading" {
            let level = Attrs::of(node).given("level").unwrap_or(1.0).clamp(1.0, HEADINGS);
            return Some(self.style_id(&format!("h{level}")));
        }
        let own = Attrs::of(node).shown("styleId").filter(|own| STYLED.contains(own));
        own.or(quote.then_some("quote")).map(|key| self.style_id(key))
    }

    fn mark_look(&mut self, node: &Value) -> Option<Element> {
        let attrs = Attrs::of(node);
        let nodes = content(node);
        let stamped = |name: &str| attrs.shown(name).map(|text| serde_json::from_str::<Value>(text).unwrap_or_default());
        if let Some(stamp) = stamped("deletedBreak") {
            return Some(Element::new("w:rPr").holding(self.revision("w:del", Attrs(&stamp))));
        }
        let deleted = nodes.iter().rfind(|node| !INLINE_ONLY.contains(&kind(node))).and_then(|last| mark(last, "deletion"));
        let covers = |mark: &Attrs<'_>| mark.text("scope").contains(['a', 'A']) || mark.text("scope").starts_with("block:");
        if let Some(mark) = deleted.filter(covers) {
            return Some(Element::new("w:rPr").holding(self.revision("w:del", mark)));
        }
        if let Some(stamp) = stamped("insertedBreak") {
            return Some(Element::new("w:rPr").holding(self.revision("w:ins", Attrs(&stamp))));
        }
        let known = attrs.0.as_object().is_some_and(|own| own.contains_key("insertedBreak"));
        let inserted = !known && !nodes.is_empty() && nodes.iter().all(|node| kind(node) == "text" && mark(node, "insertion").is_some());
        let stamp = nodes.first().and_then(|first| mark(first, "insertion")).filter(|_| inserted)?;
        Some(Element::new("w:rPr").holding(self.revision("w:ins", stamp)))
    }

    pub fn look_of(&mut self, node: &Value, lead: &Lead<'_>, frame: &Frame) -> Element {
        let attrs = Attrs::of(node);
        let mut look = paragraph_look(attrs, if lead.numbers.is_some() { 0 } else { lead.left.unwrap_or(frame.left) }, frame.quote);
        let mut set = |element: Element| put(&mut look, element, PARAGRAPH);
        self.style_of(node, frame.quote).into_iter().for_each(|style| set(valued("w:pStyle", style)));
        lead.numbers.iter().cloned().for_each(&mut set);
        if only_image(node).is_some_and(|image| image.text("align") == "center") {
            set(valued("w:jc", "center"));
        }
        self.mark_look(node).into_iter().for_each(&mut set);
        look
    }

    pub fn paragraph(&mut self, node: &Value, mut lead: Lead<'_>, frame: &Frame) -> Element {
        if kind(node) == "heading" {
            lead.numbers = self.heading_number(Attrs::of(node));
        }
        let look = self.look_of(node, &lead, frame);
        let mut parts: Vec<Element> = lead.before.iter().filter_map(|shape| self.shape(shape)).collect();
        if !lead.mark.is_empty() {
            parts.push(plain_run(lead.mark));
        }
        parts.extend(self.hosting(content(node), lead.after, frame));
        paragraph(look, self.outlined(node, parts))
    }

    fn outlined(&mut self, node: &Value, parts: Vec<Element>) -> Vec<Element> {
        let Some(name) = self.outline.name_of(node) else { return parts };
        let [start, end] = self.bookmark(&name);
        std::iter::once(start).chain(parts).chain([end]).collect()
    }

    pub fn bookmark(&mut self, name: &str) -> [Element; 2] {
        self.bookmarks += 1;
        let id = self.bookmarks.to_string();
        [Element::new("w:bookmarkStart").with("w:id", &id).with("w:name", name), Element::new("w:bookmarkEnd").with("w:id", &id)]
    }
}
