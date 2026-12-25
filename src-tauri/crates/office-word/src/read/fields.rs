use super::context::Context;
use super::inline::{Inline, Piece};
use crate::json::{attrs, kind, Mark};
use crate::xml::Element;
use serde_json::Value;

const HYPERLINK: &str = "HYPERLINK";

#[derive(Debug)]
struct Field {
    instruction: String,
    begin: usize,
    from: Option<usize>,
}

#[derive(Debug, Default)]
pub struct Fields(Vec<Field>);

fn is_picture(inline: &Inline) -> bool {
    matches!(&inline.piece, Piece::Node(node) if kind(node) == "image") || inline.piece == Piece::Spot
}

pub fn linked(href: &str, start: usize, out: &mut [Inline]) {
    let Some(range) = out.get_mut(start..) else { return };
    if href.is_empty() || range.iter().any(|inline| inline.piece == Piece::Break || inline.has_mark("link")) {
        return;
    }
    for inline in range.iter_mut().filter(|inline| inline.piece != Piece::Spot) {
        inline.marks.insert(0, Mark::new("link", attrs([("href", Value::from(href))])));
    }
}

impl Fields {
    pub fn instruct(&mut self, text: &str) {
        if let Some(field) = self.0.last_mut().filter(|field| field.from.is_none()) {
            field.instruction.push_str(text);
        }
    }

    pub fn mark(&mut self, element: &Element, out: &mut Vec<Inline>, context: &Context<'_>) {
        match element.attr("fldCharType") {
            Some("begin") => self.0.push(Field { instruction: String::new(), begin: out.len(), from: None }),
            Some("separate") => {
                let Some(field) = self.0.last_mut() else { return };
                if !out.iter().skip(field.begin).any(is_picture) {
                    out.truncate(field.begin);
                }
                field.from = Some(out.len());
            }
            Some("end") => {
                if let Some((field, from)) = self.0.pop().and_then(|field| field.from.map(|from| (field, from))) {
                    linked(&context.field_href(&field.instruction), from, out);
                }
            }
            _ => {}
        }
    }
}

pub fn words(instruction: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut quoted = false;
    for letter in instruction.chars() {
        match letter {
            '"' => {
                if quoted {
                    out.push(std::mem::take(&mut word));
                }
                quoted = !quoted;
            }
            letter if letter.is_whitespace() && !quoted => {
                if !word.is_empty() {
                    out.push(std::mem::take(&mut word));
                }
            }
            letter => word.push(letter),
        }
    }
    if !word.is_empty() {
        out.push(word);
    }
    out
}

impl Context<'_> {
    pub fn anchor(&self, anchor: &str) -> String {
        if self.bookmarks.contains(anchor) { format!("#bm-{anchor}") } else { format!("#{anchor}") }
    }

    pub fn field_href(&self, instruction: &str) -> String {
        let words = words(instruction);
        if !words.first().is_some_and(|word| word.eq_ignore_ascii_case(HYPERLINK)) {
            return String::new();
        }
        let place = words.iter().position(|word| word.eq_ignore_ascii_case("\\l")).and_then(|at| words.get(at + 1)).map_or("", String::as_str);
        let url = words.get(1).filter(|word| !word.starts_with('\\')).map_or("", String::as_str);
        match (url.is_empty(), place.is_empty()) {
            (true, true) => String::new(),
            (true, false) => self.anchor(place),
            (false, false) if !url.contains('#') => format!("{url}#{place}"),
            _ => url.to_owned(),
        }
    }
}
