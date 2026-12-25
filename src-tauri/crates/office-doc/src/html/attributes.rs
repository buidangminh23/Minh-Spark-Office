use super::style::declared;
use markup5ever_rcdom::{Handle, NodeData};
use serde_json::{Map, Value as Json};

const PIXELS_PER_POINT: f64 = 4.0 / 3.0;
const UNITS: [(&str, f64); 9] = [("px", 1.0), ("pt", PIXELS_PER_POINT), ("pc", 16.0), ("in", 96.0), ("cm", 96.0 / 2.54), ("mm", 96.0 / 25.4), ("q", 96.0 / 101.6), ("em", 16.0), ("rem", 16.0)];
const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];

pub(super) type Attrs = Map<String, Json>;

#[derive(Clone, Copy)]
pub(super) enum Take {
    Text,
    Number,
    Count,
    Present,
    Yes,
    Pixels,
    Points,
    Style,
    Stamp,
}

pub(super) type Rule = (&'static str, &'static str, Take);

pub(super) struct Element<'a> {
    pub node: &'a Handle,
    pub tag: &'a str,
    pub style: String,
}

pub(super) fn attr(node: &Handle, name: &str) -> Option<String> {
    let NodeData::Element { attrs, .. } = &node.data else { return None };
    attrs.borrow().iter().find(|attr| &*attr.name.local == name).map(|attr| attr.value.to_string())
}

pub(super) fn tag(node: &Handle) -> Option<&str> {
    match &node.data {
        NodeData::Element { name, .. } => Some(&name.local),
        _ => None,
    }
}

pub(super) fn number(text: &str) -> Option<f64> {
    let text = text.trim();
    let digits = text.chars().all(|letter| letter.is_ascii_digit() || matches!(letter, '.' | '-' | '+' | 'e' | 'E'));
    text.parse::<f64>().ok().filter(|number| digits && number.is_finite())
}

pub(super) fn leading_number(text: &str) -> Option<f64> {
    let text = text.trim_start();
    let end = text.char_indices().take_while(|(at, letter)| letter.is_ascii_digit() || *letter == '.' || *at == 0 && matches!(letter, '-' | '+')).last()?.0 + 1;
    (1..=end).rev().find_map(|end| number(&text[..end]))
}

pub(super) fn whole(number: f64) -> Json {
    if number.fract() == 0.0 && number.abs() < 1e15 { Json::from(number as i64) } else { Json::from(number) }
}

pub(super) fn pixels(text: &str) -> Option<f64> {
    let text = text.trim();
    let digits = text.trim_end_matches(|letter: char| letter.is_ascii_alphabetic());
    let amount = number(digits)?;
    match text[digits.len()..].to_lowercase().as_str() {
        "" => (amount == 0.0).then_some(0.0),
        unit => UNITS.iter().find(|entry| entry.0 == unit).map(|entry| amount * entry.1),
    }
}

fn stamp(text: &str) -> Option<Json> {
    let read: Json = serde_json::from_str(text).ok().filter(Json::is_object)?;
    let date = whole(read["date"].as_f64().unwrap_or_default());
    Some(format!("{{\"author\":{},\"date\":{date}}}", Json::from(read["author"].as_str().unwrap_or_default())).into())
}

fn margin_side(style: &str, name: &str) -> Option<f64> {
    let side = SIDES.iter().position(|side| name.strip_prefix("margin-") == Some(side))?;
    let parts: Vec<&str> = declared(style, "margin")?.split_whitespace().collect();
    let index = match (parts.len(), side) {
        (1, _) => 0,
        (2, side) => side % 2,
        (3, 3) => 1,
        (_, side) => side,
    };
    pixels(parts.get(index)?)
}

fn length(style: &str, name: &str) -> Option<f64> {
    declared(style, name).and_then(pixels).or_else(|| margin_side(style, name))
}

impl Element<'_> {
    pub fn attr(&self, name: &str) -> Option<String> {
        attr(self.node, name)
    }

    pub fn has(&self, name: &str) -> bool {
        self.attr(name).is_some()
    }

    fn take(&self, source: &str, take: Take) -> Option<Json> {
        match take {
            Take::Text => self.attr(source).map(Json::from),
            Take::Number => self.attr(source).and_then(|text| number(&text)).filter(|number| *number != 0.0).map(whole),
            Take::Count => self.attr(source).and_then(|text| number(&text)).map(whole),
            Take::Present => self.has(source).then_some(Json::Bool(true)),
            Take::Yes => self.attr(source).map(|text| Json::Bool(text == "true")),
            Take::Pixels => length(&self.style, source).map(whole),
            Take::Points => length(&self.style, source).map(|size| whole(size / PIXELS_PER_POINT)),
            Take::Stamp => self.attr(source).and_then(|text| stamp(&text)),
            Take::Style => declared(&self.style, source).map(|text| text.replace(['"', '\''], "").into()),
        }
    }

    pub fn read(&self, rules: &[Rule], attrs: &mut Attrs) {
        for (key, source, take) in rules {
            if let Some(value) = self.take(source, *take) {
                attrs.insert((*key).to_owned(), value);
            }
        }
    }
}

pub(super) const BLOCK: &[Rule] = &[
    ("indent", "data-indent", Take::Number),
    ("spaceBefore", "margin-top", Take::Points),
    ("spaceAfter", "margin-bottom", Take::Points),
    ("indentRight", "margin-right", Take::Pixels),
    ("firstLine", "text-indent", Take::Pixels),
    ("styleId", "data-style", Take::Text),
    ("keepNext", "data-keep-next", Take::Present),
    ("pageBreakBefore", "data-break-before", Take::Present),
    ("dropCap", "data-dropcap", Take::Present),
    ("dropCapMode", "data-dropcap-mode", Take::Text),
    ("dropCapLines", "data-dropcap-lines", Take::Number),
    ("dropCapGap", "data-dropcap-gap", Take::Count),
    ("captionKind", "data-caption", Take::Text),
    ("captionFormat", "data-caption-format", Take::Text),
    ("shading", "data-shading", Take::Text),
    ("borderSides", "data-border-sides", Take::Text),
    ("borderStyle", "data-border-style", Take::Text),
    ("borderColor", "data-border-color", Take::Text),
    ("borderWidth", "data-border-width", Take::Number),
    ("cover", "data-cover", Take::Present),
    ("noLineNumbers", "data-no-line-numbers", Take::Present),
    ("proofLang", "data-proof-lang", Take::Text),
    ("noProof", "data-no-proof", Take::Present),
    ("locked", "data-locked", Take::Text),
    ("insertedBreak", "data-inserted-break", Take::Stamp),
    ("deletedBreak", "data-deleted-break", Take::Stamp),
];

pub(super) const HEADING: &[Rule] = &[("numberLabel", "data-number-label", Take::Text), ("tocHide", "data-toc-hide", Take::Present)];

pub(super) const LIST: &[Rule] = &[("levelIndent", "data-level-indent", Take::Text), ("listStyle", "data-list-style", Take::Text), ("series", "data-series", Take::Text)];

pub(super) const TABLE: &[Rule] = &[
    ("tableStyle", "data-table-style", Take::Text),
    ("autofit", "data-autofit", Take::Text),
    ("tableAlign", "data-table-align", Take::Text),
    ("tableWidth", "data-table-width", Take::Count),
    ("cellPadding", "data-cell-padding", Take::Count),
];

pub(super) const CELL: &[Rule] = &[("vAlign", "vertical-align", Take::Style), ("cellBorders", "data-cell-borders", Take::Text), ("textDirection", "data-text-direction", Take::Text)];

pub(super) const IMAGE: &[Rule] = &[
    ("alt", "alt", Take::Text),
    ("title", "title", Take::Text),
    ("frame", "data-frame", Take::Text),
    ("meta", "data-meta", Take::Text),
    ("align", "data-align", Take::Text),
    ("wrap", "data-wrap", Take::Text),
    ("position", "data-position", Take::Text),
    ("offsetX", "data-offset-x", Take::Number),
    ("offsetY", "data-offset-y", Take::Number),
    ("zIndex", "data-z-index", Take::Number),
    ("wrapGap", "data-wrap-gap", Take::Number),
    ("flipH", "data-flip-h", Take::Present),
    ("flipV", "data-flip-v", Take::Present),
    ("rotate", "data-rotate", Take::Number),
    ("hidden", "data-object-hidden", Take::Present),
    ("name", "data-object-name", Take::Text),
];

pub(super) const TEXT_STYLE: &[Rule] = &[
    ("fontSize", "font-size", Take::Style),
    ("color", "color", Take::Style),
    ("backgroundColor", "background-color", Take::Style),
    ("letterSpacing", "letter-spacing", Take::Style),
    ("textTransform", "text-transform", Take::Style),
    ("fontVariant", "font-variant", Take::Style),
    ("textShadow", "text-shadow", Take::Style),
    ("underlineStyle", "data-underline", Take::Text),
    ("underlineColor", "data-underline-color", Take::Text),
];
