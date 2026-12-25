use super::attrs::{color, Attrs};
use super::build::{counted, twips, valued};
use super::order::{ordered, put, PARAGRAPH, SECTION};
use super::region::{number_of, Zone};
use super::Writer;
use crate::json::{content, kind};
use crate::paper::{closest, size_of, twips_of};
use crate::units::TWIPS_PER_PX;
use crate::xml::{Element, Node};
use serde_json::Value;

pub const EDGE: i64 = 480;
const DEFAULT_MARGIN: f64 = 96.0;
const LEAST_WIDTH: f64 = 200.0;
const COLUMN_GAP: i64 = 480;
const MAX_COLUMNS: f64 = 9.0;
const BORDER_COLOR: &str = "334155";
const BORDER_SPACE: &str = "24";
const EIGHTHS_PER_PX: f64 = 6.0;
const LINE_DISTANCE: &str = "360";
const NOTE_FORMATS: [(&str, &str); 4] = [("lower-alpha", "lowerLetter"), ("lower-roman", "lowerRoman"), ("symbol", "chicago"), ("decimal", "decimal")];

#[derive(Debug)]
struct Part {
    kind: &'static str,
    columns: i64,
    elements: Vec<Element>,
}

fn next_kind(node: &Value) -> Option<&'static str> {
    let kinds = [("next", "nextPage"), ("even", "evenPage"), ("odd", "oddPage")];
    (kind(node) == "pageBreak").then(|| kinds.into_iter().find(|entry| entry.0 == Attrs::of(node).text("kind")).map(|entry| entry.1)).flatten()
}

fn closed(elements: &mut Vec<Element>, section: Element) {
    let ready = |last: &Element| last.is("p") && last.child("pPr").is_none_or(|own| own.child("sectPr").is_none());
    if !elements.last().is_some_and(ready) {
        elements.push(Element::new("w:p"));
    }
    let Some(last) = elements.last_mut() else { return };
    if last.child("pPr").is_none() {
        last.children.insert(0, Node::Element(Element::new("w:pPr")));
    }
    if let Some(Node::Element(look)) = last.children.first_mut() {
        put(look, section, PARAGRAPH);
    }
}

fn margin(page: Attrs<'_>, side: &str) -> f64 {
    Attrs(page.get("margins")).given(side).filter(|px| *px >= 0.0).unwrap_or(DEFAULT_MARGIN)
}

pub fn paper(page: Attrs<'_>) -> (f64, f64) {
    let (width, height) = size_of(page.shown("size").unwrap_or("A4"));
    if page.text("orientation") == "landscape" { (height, width) } else { (width, height) }
}

pub fn content_width(page: Attrs<'_>) -> f64 {
    (paper(page).0 - margin(page, "left") - margin(page, "right") - page.number("gutter").max(0.0)).max(LEAST_WIDTH)
}

pub fn sheet_size(page: Attrs<'_>) -> Element {
    let (width, height) = twips_of(page.shown("size").unwrap_or("A4"));
    let landscape = page.text("orientation") == "landscape";
    let (width, height) = if landscape { (height, width) } else { (width, height) };
    let out = Element::new("w:pgSz").with("w:w", width.to_string()).with("w:h", height.to_string());
    if landscape { out.with("w:orient", "landscape") } else { out }
}

pub fn sheet_margins(page: Attrs<'_>, edges: (String, String)) -> Element {
    let side = |out: Element, name: &str| out.with(&format!("w:{name}"), twips(margin(page, name)).to_string());
    let out = ["top", "right", "bottom", "left"].into_iter().fold(Element::new("w:pgMar"), side);
    out.with("w:header", edges.0).with("w:footer", edges.1).with("w:gutter", twips(page.number("gutter").max(0.0)).to_string())
}

pub fn page_borders(page: Attrs<'_>) -> Option<Element> {
    let kind = page.shown("pageBorder").filter(|kind| *kind != "none")?;
    let style = if ["double", "dashed", "dotted", "thick"].contains(&kind) { kind } else { "single" };
    let size = ((page.given("pageBorderWidth").unwrap_or(1.0) * EIGHTHS_PER_PX).round() as i64).clamp(2, 96).to_string();
    let color = color(page.text("pageBorderColor")).unwrap_or_else(|| BORDER_COLOR.to_owned());
    let side = |name: &str| {
        let out = valued(name, style).with("w:sz", &size).with("w:space", BORDER_SPACE).with("w:color", &color);
        if kind == "shadow" { out.with("w:shadow", "1") } else { out }
    };
    Some(Element::new("w:pgBorders").with("w:offsetFrom", "page").holding_all(["w:top", "w:left", "w:bottom", "w:right"].map(side)))
}

pub fn line_numbers(page: Attrs<'_>) -> Option<Element> {
    if !page.flag("lineNumbers") {
        return None;
    }
    let restart = match page.text("lineNumberMode") {
        "page" => "newPage",
        "section" => "newSection",
        _ => "continuous",
    };
    let step = page.given("lineNumberStep").filter(|step| *step >= 1.0).unwrap_or(1.0) as i64;
    Some(Element::new("w:lnNumType").with("w:countBy", step.to_string()).with("w:distance", LINE_DISTANCE).with("w:restart", restart))
}

pub fn columns(page: Attrs<'_>, count: i64) -> Element {
    let gap = page.given("columnGap").filter(|gap| *gap >= 0.0).map_or(COLUMN_GAP, twips);
    let out = Element::new("w:cols").with("w:space", gap.to_string());
    if count < 2 {
        return out;
    }
    let out = out.with("w:num", count.to_string()).with("w:equalWidth", "1");
    if page.flag("columnLine") { out.with("w:sep", "1") } else { out }
}

pub fn page_numbering(page: Attrs<'_>, first: bool) -> Element {
    let roman = page.text("pageNumberFormat") == "roman";
    let out = Element::new("w:pgNumType").with("w:fmt", if roman { "upperRoman" } else { "decimal" });
    if first { out.with("w:start", (page.given("pageNumberStart").unwrap_or(1.0).max(0.0) as i64).to_string()) } else { out }
}

pub fn vertical(page: Attrs<'_>) -> Option<Element> {
    let align = [("center", "center"), ("justify", "both"), ("bottom", "bottom")].into_iter().find(|entry| entry.0 == page.text("verticalAlign"))?;
    Some(valued("w:vAlign", align.1))
}

pub fn note_look(page: Attrs<'_>, name: &str) -> Option<Element> {
    let foot = name == "w:footnotePr";
    let format = page.shown(if foot { "footnoteFormat" } else { "endnoteFormat" }).and_then(|format| NOTE_FORMATS.iter().find(|entry| entry.0 == format));
    let start = page.given("footnoteStart").filter(|start| foot && *start > 1.0);
    let restart = [("page", "eachPage"), ("section", "eachSect")].into_iter().find(|entry| foot && entry.0 == page.text("footnoteRestart"));
    let parts = [format.map(|format| valued("w:numFmt", format.1)), start.map(|start| counted("w:numStart", start as i64)), restart.map(|restart| valued("w:numRestart", restart.1))];
    let out = Element::new(name).holding_all(parts.into_iter().flatten());
    (!out.children.is_empty()).then_some(out)
}

pub fn page_columns(page: Attrs<'_>) -> i64 {
    page.given("columns").unwrap_or(1.0).clamp(1.0, MAX_COLUMNS) as i64
}

pub fn same_paper(size: &Element, page: Attrs<'_>) -> bool {
    let side = |name: &str| size.number(name).unwrap_or(0.0) / TWIPS_PER_PX;
    closest(side("w"), side("h")) == page.shown("size").unwrap_or("A4")
}

impl Writer<'_> {
    fn section(&mut self, kind: &str, count: i64, first: Option<Vec<Element>>) -> Element {
        let page = self.page;
        let title = (first.is_some() && page.flag("differentFirstPage")).then(|| Element::new("w:titlePg"));
        let numbering = page_numbering(page, first.is_some());
        let notes = ["w:footnotePr", "w:endnotePr"].map(|name| note_look(page, name));
        let parts = notes.into_iter().chain([Some(valued("w:type", kind)), Some(sheet_size(page)), Some(sheet_margins(page, (EDGE.to_string(), EDGE.to_string()))), page_borders(page), line_numbers(page), Some(numbering)]);
        let parts = parts.chain([Some(columns(page, count)), vertical(page), title]).flatten();
        let mut out = ordered("w:sectPr", parts, SECTION);
        let references = first.unwrap_or_default();
        out.children.splice(0..0, references.into_iter().map(Node::Element));
        out
    }

    fn parts(&mut self, nodes: &[Value]) -> Vec<Part> {
        let base = page_columns(self.page);
        let frame = |count: i64, page: Attrs<'_>| {
            let gaps = (count - 1) as f64 * page.given("columnGap").unwrap_or(COLUMN_GAP as f64 / TWIPS_PER_PX);
            super::frame::Frame::story(((content_width(page) - gaps) / count as f64).max(1.0))
        };
        let mut out = vec![Part { kind: "nextPage", columns: base, elements: Vec::new() }];
        let mut from = 0;
        for (at, node) in nodes.iter().enumerate() {
            let jump = next_kind(node);
            let split = kind(node) == "columnSection";
            if jump.is_none() && !split {
                continue;
            }
            let written = self.blocks(&nodes[from..at], &frame(base, self.page));
            if let Some(last) = out.last_mut() {
                last.elements.extend(written);
            }
            from = at + 1;
            if split {
                let count = Attrs::of(node).given("count").unwrap_or(2.0).clamp(1.0, MAX_COLUMNS) as i64;
                let elements = self.story(content(node), &frame(count, self.page));
                out.retain(|part| !part.elements.is_empty() || part.kind != "continuous");
                out.push(Part { kind: "continuous", columns: count, elements });
            }
            out.push(Part { kind: jump.unwrap_or("continuous"), columns: base, elements: Vec::new() });
        }
        let written = self.blocks(&nodes[from..], &frame(base, self.page));
        if let Some(last) = out.last_mut() {
            last.elements.extend(written);
        }
        out
    }

    pub fn body(&mut self, nodes: &[Value]) -> Element {
        let mut parts = self.parts(nodes);
        if parts.len() > 1 && parts[0].elements.is_empty() && parts[1].kind == "continuous" {
            parts.remove(0);
            parts[0].kind = "nextPage";
        }
        if parts.len() > 1 && parts.last().is_some_and(|last| last.elements.is_empty() && last.kind == "continuous") {
            parts.pop();
        }
        let mut references = Some(self.references());
        let mut body = Element::new("w:body");
        let last = parts.len() - 1;
        for (at, mut part) in parts.into_iter().enumerate() {
            let section = self.section(part.kind, part.columns, references.take());
            if at < last {
                closed(&mut part.elements, section);
                body = body.holding_all(part.elements);
                continue;
            }
            if !part.elements.last().is_some_and(|last| last.is("p")) {
                part.elements.push(Element::new("w:p"));
            }
            body = body.holding_all(part.elements).holding(section);
        }
        body
    }

    pub fn references(&mut self) -> Vec<Element> {
        let mut out = Vec::new();
        let page = self.page;
        for (zone, tag) in [(Zone::Header, "w:headerReference"), (Zone::Footer, "w:footerReference")] {
            let name = zone.name();
            let own = |suffix: &str| page.text(&format!("{name}{suffix}"));
            let number = number_of(page, zone);
            let mut wanted = vec![("default", own(""), number)];
            if page.flag("differentFirstPage") {
                wanted.push(("first", own("First"), None));
            }
            if page.flag("differentOddEven") {
                wanted.push(("even", own("Even"), number));
            }
            for (kind, text, number) in wanted {
                let marked = zone == Zone::Header && self.watermarked();
                if text.is_empty() && number.is_none() && !marked && kind == "default" {
                    continue;
                }
                let id = self.region(zone, text, number);
                out.push(Element::new(tag).with("w:type", kind).with("r:id", id));
            }
        }
        out
    }
}
