use crate::js::{Lookup, Object};
use crate::links::safe_url;
use serde_json::Value;

const MAX_FONT_SIZE: f64 = 4000.0;
const WORDS: [&str; 3] = ["fontFamily", "color", "highlight"];
const FLAGS: [&str; 4] = ["bold", "italic", "underline", "strike"];
const EXTRAS: [&str; 2] = ["equation", "caps"];

pub struct Units<'a> {
    text: &'a str,
    offsets: Vec<usize>,
}

#[derive(Clone, Copy)]
pub struct Piece<'a> {
    pub text: &'a str,
    pub link: Option<&'a Object>,
    pub mark: Option<&'a Object>,
}

#[derive(Clone, Copy)]
struct Span<'a> {
    from: usize,
    to: usize,
    item: Option<&'a Object>,
}

impl<'a> Units<'a> {
    pub fn new(text: &'a str) -> Self {
        let mut offsets = Vec::with_capacity(text.len() + 1);
        for (at, character) in text.char_indices() {
            offsets.extend(std::iter::repeat_n(at, character.len_utf16()));
        }
        offsets.push(text.len());
        Self { text, offsets }
    }

    pub fn len(&self) -> usize {
        self.offsets.len() - 1
    }

    pub fn slice(&self, from: usize, to: usize) -> &'a str {
        let at = |index: usize| self.offsets[index.min(self.len())];
        &self.text[at(from)..at(to.max(from))]
    }

    pub fn range(&self, item: &Object) -> Option<(usize, usize)> {
        let start = item.get("start")?.as_u64()? as usize;
        let text = item.text("text")?;
        let from = *self.offsets.get(start)?;
        let whole = self.text[from..].starts_with(text);
        whole.then(|| (start, start + crate::js::utf16_len(text)))
    }
}

pub fn word<'a>(item: &'a Object, name: &str) -> Option<&'a str> {
    item.text(name).filter(|text| !text.trim().is_empty())
}

pub fn font_size(item: &Object) -> Option<f64> {
    item.float("fontSize").filter(|size| *size > 0.0 && *size <= MAX_FONT_SIZE)
}

pub fn switch(item: &Object, name: &str) -> Option<bool> {
    item.get(name).and_then(Value::as_bool)
}

pub fn has_format(mark: &Object) -> bool {
    WORDS.iter().any(|name| word(mark, name).is_some()) || FLAGS.iter().any(|name| switch(mark, name).is_some()) || font_size(mark).is_some()
}

fn is_useful(mark: &Object) -> bool {
    has_format(mark) || EXTRAS.iter().any(|name| mark.filled(name).is_some()) || mark.float("baseline").is_some_and(|value| value != 0.0)
}

fn is_target(link: &Object) -> bool {
    link.text("url").is_some_and(|url| safe_url(url).is_some()) || link.filled("slideId").is_some()
}

pub struct Ranges<'a> {
    units: Units<'a>,
    links: Vec<Span<'a>>,
    marks: Vec<Span<'a>>,
}

impl<'a> Ranges<'a> {
    pub fn new(text: &'a str, element: &'a Object) -> Self {
        let units = Units::new(text);
        let marks = if element.filled("field").is_some() { &[] } else { element.list("textMarks") };
        let spans = |items: &'a [Value], usable: fn(&Object) -> bool| -> Vec<Span<'a>> {
            let objects = items.iter().filter_map(Value::as_object).filter(|item| usable(item));
            objects.filter_map(|item| units.range(item).filter(|(from, to)| to > from).map(|(from, to)| Span { from, to, item: Some(item) })).collect()
        };
        let links = spans(element.list("textLinks"), is_target);
        let mut marks = spans(marks, is_useful);
        marks.sort_by_key(|span| span.from);
        Self { units, links, marks }
    }

    pub fn units(&self) -> &Units<'a> {
        &self.units
    }

    pub fn pieces(&self, from: usize, to: usize) -> Vec<Piece<'a>> {
        let mut pieces = Vec::new();
        for link in split(&self.links, from, to) {
            for mark in split(&self.marks, link.from, link.to) {
                pieces.push(Piece { text: self.units.slice(mark.from, mark.to), link: link.item, mark: mark.item });
            }
        }
        pieces
    }
}

fn split<'a>(spans: &[Span<'a>], from: usize, to: usize) -> Vec<Span<'a>> {
    let mut parts = Vec::new();
    let mut cursor = from;
    for span in spans {
        let (left, right) = (span.from.max(from), span.to.min(to));
        if right <= left || left < cursor {
            continue;
        }
        if cursor < left {
            parts.push(Span { from: cursor, to: left, item: None });
        }
        parts.push(Span { from: left, to: right, item: span.item });
        cursor = right;
    }
    if cursor < to || parts.is_empty() {
        parts.push(Span { from: cursor, to, item: None });
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn marks_and_links_split_text_by_utf16_offsets() {
        let element = json!({"textMarks": [{"start": 3, "text": "đậm", "bold": true}, {"start": 90, "text": "x", "bold": true}], "textLinks": [{"start": 5, "text": "m xa", "url": "https://example.com"}]});
        let element = element.as_object().expect("object");
        let text = "😀 đậm xa";
        let ranges = Ranges::new(text, element);
        let shown: Vec<(&str, bool, bool)> = ranges.pieces(0, ranges.units().len()).iter().map(|piece| (piece.text, piece.link.is_some(), piece.mark.is_some())).collect();
        assert_eq!(shown, [("😀 ", false, false), ("đậ", false, true), ("m", true, true), (" xa", true, false)]);
    }
}
