use super::art::art;
use super::color::{Color, Paint, Stroke};
use super::context::Context;
use super::inline::Piece;
use super::theme::channels;
use crate::json::{self, attrs};
use crate::svg;
use crate::units::number;
use crate::xml::{parse_number, Element};
use serde_json::Value;

const UNITS: [(&str, f64); 6] = [("pt", 1.0 / 0.75), ("px", 1.0), ("in", 96.0), ("cm", 96.0 / 2.54), ("mm", 9.6 / 2.54), ("pc", 16.0)];
const PRESETS: [(&str, &str); 12] = [
    ("1", "rect"), ("2", "roundRect"), ("3", "ellipse"), ("4", "diamond"), ("5", "triangle"), ("6", "rtTriangle"), ("13", "rightArrow"), ("20", "line"), ("32", "line"), ("66", "leftArrow"), ("67", "downArrow"), ("68", "upArrow"),
];
const NAMES: [(&str, &str); 16] = [
    ("black", "000000"), ("white", "FFFFFF"), ("red", "FF0000"), ("green", "008000"), ("blue", "0000FF"), ("yellow", "FFFF00"), ("gray", "808080"), ("silver", "C0C0C0"),
    ("navy", "000080"), ("teal", "008080"), ("maroon", "800000"), ("olive", "808000"), ("purple", "800080"), ("lime", "00FF00"), ("aqua", "00FFFF"), ("fuchsia", "FF00FF"),
];

fn length(value: Option<&str>) -> f64 {
    let value = value.unwrap_or_default().trim();
    let unit = UNITS.iter().find_map(|(unit, scale)| value.strip_suffix(unit).map(|digits| (digits, *scale)));
    let (digits, scale) = unit.unwrap_or((value, 1.0));
    parse_number(digits).unwrap_or(0.0) * scale
}

fn style<'a>(shape: &'a Element, name: &str) -> Option<&'a str> {
    shape.get("style")?.split(';').filter_map(|entry| entry.split_once(':')).find(|entry| entry.0.trim().eq_ignore_ascii_case(name)).map(|entry| entry.1.trim())
}

fn color(value: Option<&str>, fallback: [f64; 3]) -> Color {
    let name = value.and_then(|value| value.split_whitespace().next()).unwrap_or_default();
    let short = |digits: &str| (digits.len() == 3 && digits.is_ascii()).then(|| digits.chars().flat_map(|digit| [digit, digit]).collect::<String>());
    let direct = name.strip_prefix('#').and_then(|digits| channels(digits).or_else(|| channels(&short(digits)?)));
    let named = || NAMES.iter().find(|entry| entry.0.eq_ignore_ascii_case(name)).and_then(|entry| channels(entry.1));
    Color { rgb: direct.or_else(named).unwrap_or(fallback), alpha: 1.0 }
}

fn preset(shape: &Element) -> Option<&'static str> {
    match shape.local() {
        "rect" => Some("rect"),
        "roundrect" => Some("roundRect"),
        "oval" => Some("ellipse"),
        "line" => Some("line"),
        "shape" => {
            let kind = shape.get("type").and_then(|kind| kind.rsplit_once("_t")).map(|kind| kind.1).or_else(|| shape.get("o:spt"))?;
            PRESETS.iter().find(|entry| entry.0 == kind).map(|entry| entry.1)
        }
        _ => None,
    }
}

fn paint(shape: &Element) -> Paint {
    let off = |name: &str| matches!(shape.get(name).map(str::to_ascii_lowercase).as_deref(), Some("f" | "false" | "0"));
    let weight = shape.get("strokeweight").map_or(0.75, |weight| length(Some(weight)) * 0.75);
    let end = |name: &str| shape.child("stroke").and_then(|stroke| stroke.get(name)).is_some_and(|kind| kind != "none");
    let dash = shape.child("stroke").and_then(|stroke| stroke.get("dashstyle")).unwrap_or_default().to_owned();
    let stroke = Stroke { color: color(shape.get("strokecolor"), [0.0; 3]), width: weight, dash, ends: [end("startarrow"), end("endarrow")] };
    Paint { fill: (!off("filled")).then(|| color(shape.get("fillcolor"), [255.0; 3])), stroke: (!off("stroked")).then_some(stroke) }
}

struct Box {
    at: (f64, f64),
    size: (f64, f64),
    flips: (bool, bool),
}

fn place(shape: &Element) -> Box {
    if shape.is("line") {
        let point = |name: &str| {
            let mut parts = shape.get(name).unwrap_or("0,0").split(',').map(|part| length(Some(part)));
            (parts.next().unwrap_or(0.0), parts.next().unwrap_or(0.0))
        };
        let (from, to) = (point("from"), point("to"));
        return Box { at: (from.0.min(to.0), from.1.min(to.1)), size: ((to.0 - from.0).abs(), (to.1 - from.1).abs()), flips: (to.0 < from.0, to.1 < from.1) };
    }
    let flip = style(shape, "flip").unwrap_or_default();
    Box { at: (length(style(shape, "margin-left")), length(style(shape, "margin-top"))), size: (length(style(shape, "width")), length(style(shape, "height"))), flips: (flip.contains('x'), flip.contains('y')) }
}

fn image(shape: &Element) -> Option<Piece> {
    let kind = preset(shape)?;
    if ["txbxContent", "imagedata", "textpath"].iter().any(|name| shape.find(name).is_some()) || style(shape, "visibility") == Some("hidden") {
        return None;
    }
    let place = place(shape);
    let drawn = art(kind, place.size, place.flips, &paint(shape)).filter(|_| place.size.0 + place.size.1 > 0.0)?;
    let mut out = attrs([("src", svg::url(&drawn.svg).into()), ("alt", shape.get("alt").unwrap_or_default().into()), ("width", number(drawn.size.0)), ("height", number(drawn.size.1))]);
    if let Some(angle) = style(shape, "rotation").and_then(parse_number).filter(|angle| *angle != 0.0) {
        out.insert("rotate".to_owned(), number(angle));
    }
    if style(shape, "position") == Some("absolute") {
        let behind = style(shape, "z-index").and_then(parse_number).is_some_and(|layer| layer < 0.0);
        let floating: [(&str, Value); 5] = [
            ("wrap", if behind { "behind" } else { "front" }.into()),
            ("position", "column".into()),
            ("align", "inline".into()),
            ("offsetX", number((place.at.0 + drawn.corner.0).round())),
            ("offsetY", number((place.at.1 + drawn.corner.1).round())),
        ];
        out.extend(attrs(floating));
    }
    Some(Piece::Node(json::node("image", out, Vec::new())))
}

impl Context<'_> {
    pub fn vml_shapes(&self, picture: &Element) -> Vec<Piece> {
        ["rect", "roundrect", "oval", "line", "shape"].iter().flat_map(|name| picture.descendants_outside(name, "txbxContent")).filter_map(image).collect()
    }
}
