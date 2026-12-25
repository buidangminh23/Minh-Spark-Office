use super::attrs::Attrs;
use super::build::{paragraph, run, shaded, twips, valued};
use super::frame::Frame;
use super::order::{ordered, PARAGRAPH};
use super::para::{alignment, is_hosted, ruled, trailing, Lead};
use super::run::{fonts, sized};
use super::Writer;
use crate::json::{content, kind};
use crate::xml::Element;
use serde_json::{json, Value};

const INLINE: [&str; 11] = ["text", "hardBreak", "footnote", "smartChip", "mergeField", "docField", "crossRef", "citation", "bookmark", "indexEntry", "authorityEntry"];
const LISTS: [&str; 6] = ["tableOfContents", "figureList", "bibliography", "docIndex", "endnoteList", "authorityList"];
const CODE_FONT: &str = "Consolas";
const CODE_SIZE: i64 = 20;
const CODE_FILL: &str = "F4F5F7";
const RULE_COLOR: &str = "C8CED8";
const RULE_SIZE: i64 = 6;
const RULE_SPACE: i64 = 1;
const NUMBER_ROOM: f64 = 80.0;
const BOX_COLOR: &str = "334155";
const BOX_SIZE: i64 = 6;
const BOX_SPACE: i64 = 4;

fn is_inline(node: &Value) -> bool {
    INLINE.contains(&kind(node))
}

fn code(node: &Value) -> Vec<Element> {
    let text: String = content(node).iter().filter_map(|child| child["text"].as_str()).collect();
    let line = |line: &str| {
        let spacing = Element::new("w:spacing").with("w:before", "0").with("w:after", "0");
        let look = ordered("w:pPr", [shaded(CODE_FILL), spacing], PARAGRAPH);
        let own = Element::new("w:rPr").holding(fonts(CODE_FONT)).holding_all(sized(CODE_SIZE));
        paragraph(look, [run(Some(own), super::build::pieces(if line.is_empty() { " " } else { line }, false))])
    };
    text.split('\n').map(line).collect()
}

fn tab(kind: &str, position: i64) -> Element {
    valued("w:tab", kind).with("w:pos", position.to_string())
}

fn boxed(attrs: Attrs<'_>) -> Element {
    let color = attrs.color("color").unwrap_or_else(|| BOX_COLOR.to_owned());
    let side = |name| ruled(name, "single", (BOX_SIZE, BOX_SPACE, &color));
    Element::new("w:pBdr").holding_all(["w:top", "w:left", "w:bottom", "w:right"].map(side))
}

impl Writer<'_> {
    pub fn blocks(&mut self, nodes: &[Value], frame: &Frame) -> Vec<Element> {
        let mut out = Vec::new();
        let mut waiting: Vec<&Value> = Vec::new();
        let mut rest = nodes;
        while let Some(node) = rest.first() {
            let mut taken = 1;
            if Attrs::of(node).flag("hidden") {
                rest = &rest[1..];
                continue;
            }
            if is_hosted(node, "next") {
                waiting.push(node);
            } else if ["paragraph", "heading"].contains(&kind(node)) {
                taken += trailing(&rest[1..]);
                out.push(self.paragraph(node, Lead { before: std::mem::take(&mut waiting), after: &rest[1..taken], ..Lead::default() }, frame));
            } else {
                out.extend(self.standing(std::mem::take(&mut waiting)));
                taken = rest.iter().take_while(|node| is_inline(node)).count().max(1);
                out.extend(if is_inline(node) { vec![self.paragraph(&json!({ "type": "paragraph", "content": &rest[..taken] }), Lead::default(), frame)] } else { self.block(node, frame) });
            }
            rest = &rest[taken..];
        }
        out.extend(self.standing(waiting));
        out
    }

    pub fn story(&mut self, nodes: &[Value], frame: &Frame) -> Vec<Element> {
        let mut out = self.blocks(nodes, frame);
        if !out.last().is_some_and(|last| last.is("p")) {
            out.push(Element::new("w:p"));
        }
        out
    }

    fn standing(&mut self, shapes: Vec<&Value>) -> Vec<Element> {
        shapes.into_iter().filter_map(|shape| self.shape_block(shape)).collect()
    }

    fn shape_block(&mut self, node: &Value) -> Option<Element> {
        let shape = self.shape(node)?;
        let own: Value = serde_json::from_str(Attrs::of(node).text("wordShape")).unwrap_or_default();
        let align = own["place"]["align"].as_str().and_then(alignment).filter(|align| *align != "left");
        Some(paragraph(Element::new("w:pPr").holding_all(align.map(|align| valued("w:jc", align))), [shape]))
    }

    fn block(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let attrs = Attrs::of(node);
        match kind(node) {
            "blockquote" => self.blocks(content(node), &Frame { quote: true, ..frame.clone() }),
            "codeBlock" => code(node),
            "horizontalRule" => vec![paragraph(Element::new("w:pPr").holding(Element::new("w:pBdr").holding(ruled("w:bottom", "single", (RULE_SIZE, RULE_SPACE, RULE_COLOR)))), [])],
            "pageBreak" => self.broken(attrs.text("kind")).into_iter().collect(),
            "image" => self.image(node, frame).map(|image| paragraph(Element::new("w:pPr").holding(valued("w:jc", "center")), [image])).into_iter().collect(),
            "bulletList" | "orderedList" => self.list(node, frame),
            "taskList" => self.tasks(node, frame),
            "table" => self.table(node, frame),
            "textBox" | "shapeGroup" if attrs.shown("wordShape").is_some() => self.shape_block(node).into_iter().collect(),
            "textBox" => self.boxed(node, frame),
            "equation" => vec![self.formula(attrs, frame)],
            name if LISTS.contains(&name) => self.listing(name, attrs, frame),
            _ if content(node).is_empty() => vec![paragraph(Element::new("w:pPr"), self.inlines(std::slice::from_ref(node), frame))],
            _ => self.blocks(content(node), frame),
        }
    }

    pub fn broken(&mut self, kind: &str) -> Option<Element> {
        let mark = match kind {
            "continuous" | "wrap" => return None,
            "column" => "column",
            _ => "page",
        };
        Some(paragraph(Element::new("w:pPr"), [run(None, [Element::new("w:br").with("w:type", mark)])]))
    }

    fn formula(&mut self, attrs: Attrs<'_>, frame: &Frame) -> Element {
        let math = super::formula::inline(attrs);
        let align = attrs.shown("align").and_then(alignment).unwrap_or("center");
        let border = attrs.flag("boxed").then(|| boxed(attrs));
        if !attrs.flag("numbered") {
            let spread = Element::new("m:oMathPara").holding(Element::new("m:oMathParaPr").holding(Element::new("m:jc").with("m:val", if align == "both" { "center" } else { align }))).holding(math);
            return paragraph(ordered("w:pPr", border.into_iter().chain([valued("w:jc", align)]), PARAGRAPH), [spread]);
        }
        self.equations += 1;
        let first = match align {
            "right" => Some(tab("right", twips(frame.width - NUMBER_ROOM))),
            "left" => None,
            _ => Some(tab("center", twips(frame.width / 2.0))),
        };
        let lead = first.is_some().then(|| run(None, [Element::new("w:tab")]));
        let tabs = Element::new("w:tabs").holding_all(first).holding(tab("right", twips(frame.width)));
        let number = run(None, super::build::pieces(&format!("\t({})", self.equations), false));
        paragraph(ordered("w:pPr", border.into_iter().chain([tabs]), PARAGRAPH), lead.into_iter().chain([math, number]))
    }
}
