use super::attrs::{color, leading_number, marks, Attrs};
use super::build::{counted, shaded, valued};
use super::frame::Head;
use super::order::{put, RUN};
use crate::read::HIGHLIGHTS;
use crate::units::TWIPS_PER_PX;
use crate::xml::Element;
use serde_json::Value;

const PT_PER_PX: f64 = 0.75;
const CODE_FONT: &str = "Consolas";
const CODE_FILL: &str = "F1F3F5";
const DEFAULT_HIGHLIGHT: &str = "FFF59D";
const UNDERLINES: [(&str, &str); 5] = [("solid", "single"), ("double", "double"), ("dotted", "dotted"), ("dashed", "dash"), ("wavy", "wave")];

fn half_points(size: &str) -> Option<i64> {
    let number = leading_number(size)?;
    let points = if size.trim().ends_with("px") { number * PT_PER_PX } else { number };
    Some((points * 2.0).round() as i64).filter(|size| *size > 0)
}

pub fn first_font(family: &str) -> Option<String> {
    let font = family.split(',').next().unwrap_or_default().replace(['"', '\''], "").trim().to_owned();
    (!font.is_empty()).then_some(font)
}

pub fn fonts(font: &str) -> Element {
    ["ascii", "hAnsi", "eastAsia", "cs"].iter().fold(Element::new("w:rFonts"), |out, slot| out.with(&format!("w:{slot}"), font))
}

pub fn sized(half_points: i64) -> [Element; 2] {
    [counted("w:sz", half_points), counted("w:szCs", half_points)]
}

fn highlight(attrs: Attrs<'_>) -> Element {
    let fill = attrs.color("color").unwrap_or_else(|| DEFAULT_HIGHLIGHT.to_owned());
    let named = HIGHLIGHTS.iter().find(|entry| entry.1[1..].eq_ignore_ascii_case(&fill));
    named.map_or_else(|| shaded(&fill), |entry| valued("w:highlight", entry.0))
}

fn text_style(attrs: Attrs<'_>, look: &mut Element) {
    let mut set = |element: Option<Element>| element.into_iter().for_each(|element| put(look, element, RUN));
    set(attrs.color("color").map(|color| valued("w:color", color)));
    half_points(attrs.text("fontSize")).map(sized).into_iter().flatten().for_each(|size| set(Some(size)));
    set(first_font(attrs.text("fontFamily")).map(|font| fonts(&font)));
    set(attrs.color("backgroundColor").map(|fill| shaded(&fill)));
    let spacing = attrs.number("letterSpacing");
    set((spacing != 0.0).then(|| counted("w:spacing", (spacing * TWIPS_PER_PX).round() as i64)));
    set((attrs.text("textTransform") == "uppercase").then(|| Element::new("w:caps")));
    set((attrs.text("fontVariant") == "small-caps").then(|| Element::new("w:smallCaps")));
    if let Some(line) = UNDERLINES.iter().find(|entry| entry.0 == attrs.text("underlineStyle")) {
        let tint = color(attrs.text("underlineColor"));
        set(Some(tint.into_iter().fold(valued("w:u", line.1), |out, tint| out.with("w:color", tint))));
    }
}

fn apply(name: &str, attrs: Attrs<'_>, look: &mut Element) {
    let plain = match name {
        "bold" => vec![Element::new("w:b"), Element::new("w:bCs")],
        "italic" => vec![Element::new("w:i"), Element::new("w:iCs")],
        "strike" => vec![Element::new("w:strike")],
        "underline" if look.child("u").is_none() => vec![valued("w:u", "single")],
        "subscript" | "superscript" => vec![valued("w:vertAlign", name)],
        "code" => vec![fonts(CODE_FONT), shaded(CODE_FILL)],
        "highlight" => vec![highlight(attrs)],
        "link" => vec![valued("w:rStyle", "Hyperlink")],
        "textStyle" => return text_style(attrs, look),
        _ => return,
    };
    plain.into_iter().for_each(|element| put(look, element, RUN));
}

pub fn run_look(node: &Value, head: Option<Head>) -> Option<Element> {
    let mut look = Element::new("w:rPr");
    if let Some(head) = head {
        apply("bold", Attrs(&Value::Null), &mut look);
        head.color.into_iter().for_each(|color| put(&mut look, valued("w:color", color), RUN));
    }
    marks(node).for_each(|(name, attrs)| apply(name, attrs, &mut look));
    (!look.children.is_empty()).then_some(look)
}
