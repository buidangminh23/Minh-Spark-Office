use super::context::Context;
use super::inline::{alternate, bookmark, inlines, stamp, to_nodes, Inline, Line, Piece};
use super::levels::level_label;
use super::lists::{body, Item};
use super::para::ParaLook;
use super::shapes::Boxed;
use super::styles::Style;
use super::trace::{segments, Reached};
use crate::json::{self, attrs, Attrs};
use crate::xml::Element;
use serde_json::{Map, Value};

pub const CONTAINERS: [&str; 6] = ["sdt", "sdtContent", "customXml", "smartTag", "ins", "moveTo"];
const TOC_GALLERY: &str = "Table of Contents";
const HEADING_LEVELS: f64 = 6.0;

#[derive(Debug)]
pub enum Block {
    Node(Value),
    Item(Item),
}

struct Paragraph<'a> {
    own: Option<&'a Element>,
    chain: Vec<Style>,
    name: String,
    number: Option<String>,
    level: usize,
    heading: usize,
}

fn numbering<'a>(own: Option<&'a Element>, chain: &'a [Style], name: &str) -> Option<&'a str> {
    let inherited = chain.iter().rev().filter_map(|style| style.paragraph.as_ref());
    own.into_iter().chain(inherited).filter_map(|properties| properties.child("numPr")).find_map(|numbers| numbers.child_attr(name, "val"))
}

fn heading_of(name: &str, own: Option<&Element>) -> usize {
    if let Some(level) = name.strip_prefix("heading ").and_then(|rest| rest.chars().next()).and_then(|digit| digit.to_digit(10)) {
        return (level as usize).min(HEADING_LEVELS as usize);
    }
    let outline = own.and_then(|own| own.child("outlineLvl")).and_then(|outline| outline.number("val"));
    outline.filter(|level| (0.0..HEADING_LEVELS).contains(level)).map_or(0, |level| level as usize + 1)
}

impl<'a> Paragraph<'a> {
    fn of(element: &'a Element, context: &Context<'_>) -> Self {
        let own = element.child("pPr");
        let chain: Vec<Style> = context.styles.paragraph_chain(own.and_then(|own| own.child_attr("pStyle", "val"))).into_iter().cloned().collect();
        let name = chain.last().map(|style| style.name.to_lowercase()).unwrap_or_default();
        let number = numbering(own, &chain, "numId").filter(|id| *id != "0").map(str::to_owned);
        let level = numbering(own, &chain, "ilvl").and_then(|level| level.parse::<usize>().ok()).unwrap_or(0).min(super::levels::MAX_LEVELS - 1);
        Self { own, name: name.clone(), number, level, heading: heading_of(&name, own), chain }
    }

    fn is_item(&self) -> bool {
        self.number.is_some() && self.heading == 0
    }

    fn look(&self, context: &Context<'_>) -> Attrs {
        let numbered = self.own.and_then(|own| own.child("numPr")).and_then(|numbers| numbers.child_attr("numId", "val")).is_some();
        let levels = self.number.as_ref().filter(|_| self.is_item() && numbered).map(|id| context.numbering.levels(id));
        let place = levels.and_then(|levels| levels.get(&self.level).and_then(|level| level.place));
        ParaLook::of(self.chain.iter().filter_map(|style| style.paragraph.as_ref()), self.own, place).attrs()
    }

    fn style(&self) -> Option<&'static str> {
        ["title", "subtitle"].into_iter().find(|name| *name == self.name)
    }

    fn is_quote(&self) -> bool {
        self.name == "quote" || self.name == "intense quote"
    }

    fn label(&self, context: &mut Context<'_>) -> Option<String> {
        let id = self.number.as_ref()?;
        let numbers = context.numbering.next(id, self.level);
        let label = level_label(&context.numbering.levels(id), self.level, &|at| numbers.get(at).copied());
        Some(label.trim().to_owned()).filter(|label| !label.is_empty())
    }

    fn lead(&self, mut look: Attrs, content: Vec<Value>, context: &mut Context<'_>) -> Block {
        if let Some(id) = self.number.as_ref().filter(|_| self.heading == 0) {
            let numbers = context.numbering.next(id, self.level);
            context.trace.lists.extend(context.numbering.counted(id, self.level).map(str::to_owned));
            return Block::Item(Item { id: id.clone(), level: self.level, numbers, content: vec![json::node("paragraph", look, content)] });
        }
        if self.heading > 0 {
            look.insert("level".to_owned(), self.heading.into());
            if let Some(label) = self.label(context) {
                look.insert("numberLabel".to_owned(), label.into());
                let number = self.number.clone().unwrap_or_default();
                context.trace.headings.entry(self.heading).or_insert((number, self.level));
            }
            return Block::Node(json::node("heading", look, content));
        }
        if let Some(style) = self.style() {
            look.insert("styleId".to_owned(), style.into());
        }
        let paragraph = json::node("paragraph", look, content);
        Block::Node(if self.is_quote() { json::node("blockquote", Map::new(), vec![paragraph]) } else { paragraph })
    }
}

fn page_break(kind: &str) -> Block {
    let look = if kind == "page" { Map::new() } else { attrs([("kind", kind.into())]) };
    Block::Node(json::node("pageBreak", look, Vec::new()))
}

fn is_visible(part: &[Inline]) -> bool {
    part.iter().any(Inline::is_visible)
}

fn split(written: Vec<Inline>) -> Vec<Vec<Inline>> {
    let mut parts = vec![Vec::new()];
    for inline in written {
        match (inline.piece == Piece::Break, parts.last_mut()) {
            (false, Some(part)) => part.push(inline),
            _ => parts.push(Vec::new()),
        }
    }
    parts
}

fn mark_attrs(own: Option<&Element>, last: &mut [Inline]) -> Attrs {
    let Some(run) = own.and_then(|own| own.child("rPr")) else { return Map::new() };
    let stamped = |name: &str, element: &Element| attrs([(name, Value::from(Value::Object(stamp(element)).to_string()))]);
    if let Some(deleted) = run.child("del") {
        let scope = last.iter_mut().rfind(|inline| inline.piece != Piece::Spot).and_then(|inline| inline.marks.iter_mut().find(|mark| mark.name == "deletion")).map(|mark| mark.attrs.clone());
        let Some(scope) = scope else { return stamped("deletedBreak", deleted) };
        let tail = last.iter_mut().rev().map_while(|inline| inline.marks.iter_mut().find(|mark| mark.name == "deletion" && mark.attrs == scope));
        tail.for_each(|mark| drop(mark.attrs.insert("scope".to_owned(), "A".into())));
        return Map::new();
    }
    run.child("ins").map(|inserted| stamped("insertedBreak", inserted)).unwrap_or_default()
}

struct Written {
    parts: Vec<Vec<Inline>>,
    shapes: Vec<Boxed>,
}

fn write_line(element: &Element, paragraph: &Paragraph<'_>, context: &mut Context<'_>) -> Written {
    let outer = std::mem::take(&mut context.boxes);
    let jumps = std::mem::take(&mut context.jumps);
    let chain: Vec<&Style> = paragraph.chain.iter().collect();
    let mut line = Line::new(&chain, context);
    line.out = jumps;
    inlines(element, &mut line, context);
    let shapes = std::mem::replace(&mut context.boxes, outer);
    Written { parts: split(line.out), shapes }
}

fn only_shapes(paragraph: &Paragraph<'_>, written: &Written, marks: &Attrs) -> bool {
    let plain = !paragraph.is_item() && paragraph.heading == 0 && paragraph.style().is_none() && !paragraph.is_quote();
    plain && written.parts.len() == 1 && marks.is_empty() && !is_visible(&written.parts[0]) && written.shapes.iter().any(Boxed::is_inline)
}

fn placed(shapes: Vec<Boxed>, align: Option<&Value>, written: &[Vec<Inline>], item: bool) -> (Vec<Block>, Vec<Block>) {
    let row = shapes.iter().filter(|shape| shape.is_inline()).count() > 1;
    let spots = super::shapes::spots(written);
    let (mut before, mut after, mut index) = (Vec::new(), Vec::new(), 0);
    for shape in shapes {
        if shape.is_anchored() && item {
            after.push(Block::Node(shape.into_node("prev", None, false, None)));
        } else if shape.is_anchored() {
            before.push(Block::Node(shape.into_node("next", None, false, None)));
        } else if shape.is_inline() {
            let attach = if align.is_some() && index == 0 { "own" } else { "prev" };
            let spot = spots.get(index).filter(|_| align.is_none());
            after.push(Block::Node(shape.into_node(attach, align.and_then(Value::as_str), row, spot)));
            index += 1;
        } else {
            after.push(Block::Node(shape.into_node("", None, false, None)));
        }
    }
    (before, after)
}

fn aligned_shapes(shapes: Vec<Boxed>, look: &Attrs) -> Vec<Block> {
    let align = look.get("textAlign").filter(|align| ["center", "right"].contains(&align.as_str().unwrap_or_default())).cloned().unwrap_or_default();
    let (before, after) = placed(shapes, Some(&align), &[], false);
    before.into_iter().chain(after).collect()
}

fn paragraph_blocks(element: &Element, context: &mut Context<'_>) -> Vec<Block> {
    let paragraph = Paragraph::of(element, context);
    let mut written = write_line(element, &paragraph, context);
    let marks = written.parts.last_mut().map(|last| mark_attrs(paragraph.own, last)).unwrap_or_default();
    let look = paragraph.look(context);
    let count = written.parts.len();
    if only_shapes(&paragraph, &written, &marks) {
        return aligned_shapes(written.shapes, &look);
    }
    let (before, after) = placed(written.shapes, None, if count == 1 { &written.parts } else { &[] }, paragraph.is_item());
    let mut blocks = before;
    if count > 1 && !written.parts.iter().any(|part| is_visible(part)) {
        blocks.extend((1..count).map(|_| page_break("page")));
        blocks.extend(after);
        return blocks;
    }
    for (index, part) in written.parts.into_iter().enumerate() {
        if index > 0 {
            blocks.push(page_break("page"));
        }
        let shown = is_visible(&part);
        let mut own = look.clone();
        if index + 1 == count {
            own.extend(marks.clone());
        }
        if index == 0 && (count == 1 || shown) {
            blocks.push(paragraph.lead(own, to_nodes(part), context));
        } else if index > 0 && shown {
            own.remove("pageBreakBefore");
            blocks.push(Block::Node(json::node("paragraph", own, to_nodes(part))));
        }
    }
    attach(blocks, after)
}

fn attach(mut blocks: Vec<Block>, after: Vec<Block>) -> Vec<Block> {
    let Some(Block::Item(item)) = blocks.first_mut() else {
        blocks.extend(after);
        return blocks;
    };
    for block in after {
        if let Block::Node(node) = block {
            item.content.push(node);
        }
    }
    blocks
}

fn section_break(element: &Element, context: &mut Context<'_>) -> Option<Block> {
    element.child("pPr").and_then(|own| own.child("sectPr"))?;
    context.sections += 1;
    let following = context.section_kinds.get(context.sections).map_or("nextPage", String::as_str);
    match following {
        "continuous" | "nextColumn" => None,
        "evenPage" => Some(page_break("even")),
        "oddPage" => Some(page_break("odd")),
        _ => Some(page_break("next")),
    }
}

fn is_contents(element: &Element) -> bool {
    let gallery = element.child("sdtPr").and_then(|own| own.child("docPartObj")).and_then(|part| part.child_attr("docPartGallery", "val"));
    gallery == Some(TOC_GALLERY)
}

pub fn blocks(element: &Element, context: &mut Context<'_>, out: &mut Vec<Block>) {
    match element.local() {
        "p" => {
            out.extend(paragraph_blocks(element, context));
            out.extend(section_break(element, context));
        }
        "tbl" => out.push(Block::Node(context.table(element))),
        "bookmarkStart" => {
            if let Some(name) = element.attr("name").filter(|name| context.bookmarks.contains(*name)) {
                context.jumps.push(Inline { piece: bookmark(name), marks: Vec::new() });
            }
        }
        "oMathPara" => out.extend(element.children("oMath").map(|math| Block::Node(json::node("equation", attrs([("latex", crate::math::to_latex(math).into()), ("display", true.into())]), Vec::new())))),
        "AlternateContent" => alternate(element).into_iter().flat_map(Element::elements).for_each(|child| blocks(child, context, out)),
        "sdt" if is_contents(element) => out.push(Block::Node(json::node("tableOfContents", super::contents::look(element), Vec::new()))),
        name if CONTAINERS.contains(&name) => element.elements().for_each(|child| blocks(child, context, out)),
        _ => {}
    }
}

impl Context<'_> {
    pub fn story(&mut self, parent: &Element) -> Vec<Value> {
        let mut found = Vec::new();
        for child in parent.elements() {
            blocks(child, self, &mut found);
        }
        let nodes = body(found, self, &mut Vec::new());
        if nodes.is_empty() { vec![json::paragraph()] } else { nodes }
    }

    pub fn traced(&mut self, parent: &Element) -> Vec<Value> {
        let (mut found, mut reached, mut cuts) = (Vec::new(), Vec::new(), Vec::new());
        for child in parent.elements().filter(|child| !child.is("sectPr")) {
            blocks(child, self, &mut found);
            reached.push(Reached { block: found.len(), list: self.trace.lists.len() });
        }
        let nodes = body(found, self, &mut cuts);
        self.trace.segments = segments(&reached, &cuts, &self.trace.lists);
        if nodes.is_empty() { vec![json::paragraph()] } else { nodes }
    }
}
