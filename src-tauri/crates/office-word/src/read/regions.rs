use super::styles::Styles;
use crate::symbols::symbol_from_hex;
use crate::xml::Element;
use std::collections::BTreeMap;

const SLOTS: usize = 3;
const TOKEN_PAGE: &str = "{page}";
const TOKEN_PAGES: &str = "{pages}";
const WORDED: [(&str, &str); 2] = [("Trang {page} / {pages}", "page-of"), ("Trang {page}", "page")];
const NUMBER_GAP: &str = "  ";
const DASHES: &str = "-\u{2013}\u{2014}";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Number {
    pub align: &'static str,
    pub format: &'static str,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Region {
    pub text: String,
    pub number: Option<Number>,
}

fn is_hidden(run: &Element) -> bool {
    run.child("rPr").and_then(|properties| properties.flag("vanish")) == Some(true)
}

fn runs<'a>(parent: &'a Element, out: &mut Vec<&'a Element>) {
    for element in parent.elements() {
        match element.local() {
            "r" if !is_hidden(element) => {
                out.push(element);
                runs(element, out);
            }
            "r" | "moveFrom" => {}
            _ => runs(element, out),
        }
    }
}

pub fn plain_text(paragraph: &Element) -> String {
    let mut found = Vec::new();
    runs(paragraph, &mut found);
    let mut out = String::new();
    for node in found.into_iter().flat_map(Element::elements) {
        match node.local() {
            "t" => out.push_str(&node.text()),
            "noBreakHyphen" => out.push('-'),
            "sym" => out.extend(symbol_from_hex(node.attr("font").unwrap_or_default(), node.attr("char").unwrap_or_default())),
            "tab" | "br" | "cr" => out.push(' '),
            _ => {}
        }
    }
    out.trim().to_owned()
}

fn token(instruction: &str) -> &'static str {
    match instruction.split_whitespace().next().unwrap_or_default().to_ascii_uppercase().as_str() {
        "PAGE" => TOKEN_PAGE,
        "NUMPAGES" | "SECTIONPAGES" => TOKEN_PAGES,
        _ => "",
    }
}

#[derive(Default)]
struct Field {
    instruction: String,
    result: bool,
}

#[derive(Default)]
struct LineReader {
    line: String,
    fields: Vec<Field>,
}

impl LineReader {
    fn mark(&mut self, kind: Option<&str>) {
        match kind {
            Some("begin") => self.fields.push(Field::default()),
            Some("separate") => {
                if let Some(field) = self.fields.last_mut() {
                    field.result = true;
                }
            }
            Some("end") => {
                if let Some(field) = self.fields.pop().filter(|_| self.fields.iter().all(|field| field.result)) {
                    self.line.push_str(token(&field.instruction));
                }
            }
            _ => {}
        }
    }

    fn shown(&mut self, text: &str) {
        if self.fields.iter().all(|field| field.result && token(&field.instruction).is_empty()) {
            self.line.push_str(text);
        }
    }

    fn run(&mut self, run: &Element) {
        let hidden = is_hidden(run);
        for node in run.elements() {
            match node.local() {
                "fldChar" => self.mark(node.attr("fldCharType")),
                "instrText" => {
                    if let Some(field) = self.fields.last_mut().filter(|field| !field.result) {
                        field.instruction.push_str(&node.text());
                    }
                }
                _ if hidden => {}
                "t" => self.shown(&node.text()),
                "noBreakHyphen" => self.shown("\u{2011}"),
                "br" | "cr" => self.shown(" "),
                "tab" | "ptab" if self.fields.iter().all(|field| field.result) => self.line.push('\t'),
                _ => {}
            }
        }
    }

    fn read(&mut self, parent: &Element) {
        for node in parent.elements() {
            match node.local() {
                "r" => self.run(node),
                "moveFrom" | "p" | "del" => {}
                "fldSimple" if !token(node.attr("instr").unwrap_or_default()).is_empty() => self.line.push_str(token(node.attr("instr").unwrap_or_default())),
                _ => self.read(node),
            }
        }
    }
}

fn number_format(text: &str) -> Option<&'static str> {
    if !text.contains(TOKEN_PAGE) {
        return None;
    }
    if let Some(worded) = WORDED.iter().find(|worded| worded.0 == text) {
        return Some(worded.1);
    }
    let rest = text.replace(TOKEN_PAGE, "").replace(TOKEN_PAGES, "");
    if rest.chars().any(|letter| !letter.is_whitespace() && !"/.".contains(letter) && !DASHES.contains(letter)) {
        return None;
    }
    let dashed = text.starts_with(|letter| DASHES.contains(letter)) && text.ends_with(|letter| DASHES.contains(letter)) && !text.contains(TOKEN_PAGES);
    Some(if text.contains(TOKEN_PAGES) { "page-of" } else if dashed { "dash" } else { "plain" })
}

fn numbered(text: &str) -> Option<(&str, &'static str)> {
    if let Some(format) = number_format(text) {
        return Some(("", format));
    }
    let (rest, number) = text.rsplit_once(NUMBER_GAP)?;
    Some((rest.trim_end(), number_format(number)?))
}

fn chain<'a>(paragraph: &'a Element, styles: &'a Styles) -> Vec<&'a Element> {
    let own = paragraph.child("pPr");
    let id = own.and_then(|own| own.child_attr("pStyle", "val"));
    styles.chain(id).into_iter().filter_map(|style| style.paragraph.as_ref()).chain(own).collect()
}

fn slot_of(align: &str) -> usize {
    match align {
        "center" => 1,
        "right" | "end" | "outside" => 2,
        _ => 0,
    }
}

fn first_slot(paragraph: &Element, chain: &[&Element]) -> usize {
    let framed = paragraph.child("pPr").and_then(|own| own.child_attr("framePr", "xAlign"));
    framed.or_else(|| chain.iter().rev().find_map(|own| own.child_attr("jc", "val"))).map_or(0, slot_of)
}

fn stops(chain: &[&Element]) -> Vec<usize> {
    let mut stops = BTreeMap::new();
    for stop in chain.iter().filter_map(|own| own.child("tabs")).flat_map(|tabs| tabs.children("tab")) {
        let position = stop.number("pos").unwrap_or(0.0) as i64;
        match stop.attr("val") {
            Some("clear") => drop(stops.remove(&position)),
            kind => drop(stops.insert(position, slot_of(kind.unwrap_or_default()))),
        }
    }
    stops.into_values().collect()
}

fn joined(slot: &mut String, text: &str) {
    if !slot.is_empty() {
        slot.push(' ');
    }
    slot.push_str(text);
}

fn slots(line: &str, paragraph: &Element, styles: &Styles) -> [String; SLOTS] {
    let chain = chain(paragraph, styles);
    let stops = stops(&chain);
    let mut slot = first_slot(paragraph, &chain);
    let mut out = [String::new(), String::new(), String::new()];
    for (index, part) in line.split('\t').enumerate() {
        if index > 0 {
            slot = slot.max(if stops.is_empty() { index.min(SLOTS - 1) } else { stops.get(index - 1).copied().unwrap_or(slot) });
        }
        if !part.trim().is_empty() {
            joined(&mut out[slot], part.trim());
        }
    }
    out
}

fn paragraphs<'a>(parent: &'a Element, out: &mut Vec<&'a Element>) {
    for element in parent.elements() {
        if element.is("p") {
            out.push(element);
        }
        let skipped = element.is("AlternateContent") && element.child("Choice").is_some();
        for inner in element.elements().filter(|_| skipped).filter(|inner| !inner.is("Fallback")) {
            paragraphs(inner, out);
        }
        if !skipped {
            paragraphs(element, out);
        }
    }
}

pub fn region(root: &Element, styles: &Styles, keep_number: bool) -> Region {
    let mut region = Region::default();
    let mut all = [String::new(), String::new(), String::new()];
    let mut found = Vec::new();
    paragraphs(root, &mut found);
    for paragraph in found {
        let mut reader = LineReader::default();
        reader.read(paragraph);
        for (slot, text) in slots(&reader.line, paragraph, styles).into_iter().enumerate() {
            let (rest, format) = numbered(&text).filter(|_| !keep_number).map_or((text.as_str(), None), |found| (found.0, Some(found.1)));
            if let Some(format) = format {
                region.number = Some(Number { align: ["left", "center", "right"][slot], format });
            }
            if !rest.is_empty() {
                joined(&mut all[slot], rest);
            }
        }
    }
    let [left, center, right] = all;
    region.text = if center.is_empty() && right.is_empty() { left } else { format!("{left}\t{center}\t{right}").trim_end().to_owned() };
    region
}

pub fn flat(table: &Element) -> serde_json::Value {
    let text = table.descendants("p").into_iter().map(plain_text).filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" ");
    let content = if text.is_empty() { Vec::new() } else { vec![crate::json::text(&text)] };
    crate::json::node("paragraph", crate::json::Attrs::new(), content)
}
