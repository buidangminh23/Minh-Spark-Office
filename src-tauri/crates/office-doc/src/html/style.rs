use crate::fields::Fields;
use crate::look::{color, points};
use crate::marks::{MarkKind, Marks};
use crate::node::Attrs;
use serde_json::Value as Json;
use std::sync::Arc;

const BOLD_FROM: f64 = 600.0;
const NO_FILL: [&str; 2] = ["#ffffff", "white"];

pub(super) fn declared<'a>(style: &'a str, name: &str) -> Option<&'a str> {
    let named = |part: &'a str| part.split_once(':').filter(|(key, _)| key.trim().eq_ignore_ascii_case(name)).map(|(_, value)| value.trim());
    style.split(';').rev().find_map(named).filter(|value| !value.is_empty())
}

fn seen_color(value: &str) -> Option<&str> {
    color(value).filter(|color| color.alpha > 0).map(|_| value)
}

pub(super) fn fill_of(style: &str) -> Option<&str> {
    let whole = declared(style, "background-color").or_else(|| declared(style, "background"))?;
    seen_color(whole).filter(|value| !NO_FILL.iter().any(|white| white.eq_ignore_ascii_case(value)))
}

fn link(address: Option<&str>) -> Attrs {
    let address = address?.trim();
    let known = ["http://", "https://", "mailto:", "tel:", "#"].iter().any(|start| address.to_lowercase().starts_with(start));
    known.then(|| Arc::new(Fields::from([("href", address.into())])))
}

fn switched(marks: Marks, kind: MarkKind, on: Option<bool>) -> Marks {
    match on {
        Some(true) => marks.with(kind, None),
        Some(false) => marks.without(kind),
        None => marks,
    }
}

fn is_bold(weight: &str) -> Option<bool> {
    match weight {
        "bold" | "bolder" => Some(true),
        "normal" | "lighter" => Some(false),
        number => number.parse::<f64>().ok().map(|number| number >= BOLD_FROM),
    }
}

pub(super) fn by_tag(marks: &Marks, tag: &str, attr: impl Fn(&str) -> Option<String>) -> Marks {
    let kind = match tag {
        "b" | "strong" => MarkKind::Bold,
        "i" | "em" => MarkKind::Italic,
        "u" | "ins" => MarkKind::Underline,
        "s" | "strike" | "del" => MarkKind::Strike,
        "sub" => MarkKind::Subscript,
        "sup" => MarkKind::Superscript,
        "code" | "tt" | "kbd" => MarkKind::Code,
        "mark" => return marks.highlighted(Some("#ffff00")),
        "a" => return link(attr("href").as_deref()).map_or_else(|| marks.clone(), |attrs| marks.with(MarkKind::Link, Some(attrs))),
        "font" => {
            let marks = attr("face").map_or_else(|| marks.clone(), |face| marks.styled("fontFamily", &Json::from(face)));
            return attr("color").filter(|value| seen_color(value).is_some()).map_or_else(|| marks.clone(), |value| marks.styled("color", &Json::from(value)));
        }
        _ => return marks.clone(),
    };
    marks.with(kind, None)
}

pub(super) fn by_style(marks: Marks, style: &str) -> Marks {
    let mut marks = switched(marks, MarkKind::Bold, declared(style, "font-weight").and_then(is_bold));
    marks = switched(marks, MarkKind::Italic, declared(style, "font-style").map(|value| value.starts_with("italic") || value.starts_with("oblique")));
    if let Some(lines) = declared(style, "text-decoration").or_else(|| declared(style, "text-decoration-line")) {
        marks = switched(marks, MarkKind::Underline, lines.contains("underline").then_some(true));
        marks = switched(marks, MarkKind::Strike, lines.contains("line-through").then_some(true));
    }
    marks = match declared(style, "vertical-align") {
        Some("super") => marks.with(MarkKind::Superscript, None),
        Some("sub") => marks.with(MarkKind::Subscript, None),
        _ => marks,
    };
    if let Some(family) = declared(style, "font-family").filter(|family| !family.contains("inherit")) {
        marks = marks.styled("fontFamily", &family.replace('"', "'").into());
    }
    if let Some(size) = declared(style, "font-size").filter(|size| size.ends_with("pt") || size.ends_with("px")).and_then(points) {
        marks = marks.styled("fontSize", &format!("{size}pt").into());
    }
    if let Some(value) = declared(style, "color").and_then(seen_color) {
        marks = marks.styled("color", &value.into());
    }
    match fill_of(style) {
        Some(fill) => marks.highlighted(Some(fill)),
        None => marks,
    }
}
