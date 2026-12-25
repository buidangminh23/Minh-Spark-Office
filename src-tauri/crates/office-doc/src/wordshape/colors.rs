use super::scene::photo_source;
use office_deck::color::{self, Rgba, FULL_CIRCLE, PERCENT};
use office_deck::js;
use office_deck::xml::Node;

const EMU_PER_POINT: f64 = 12_700.0;
const USUAL_ANGLE: f64 = 5_400_000.0;
const ANGLE_UNITS: f64 = 60_000.0;

pub enum Fill<'a> {
    None,
    Solid(Rgba),
    Stops { stops: Vec<(f64, Rgba)>, angle: Option<f64> },
    Picture(&'a str),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dash {
    Solid,
    Dashed,
    Dotted,
}

pub struct Line {
    pub color: Rgba,
    pub width: f64,
    pub dash: Dash,
    pub ends: [bool; 2],
}

fn number(node: &Node, name: &str) -> f64 {
    node.attr(name).and_then(js::parse_int).unwrap_or(0.0)
}

fn color_node(node: &Node) -> Option<Rgba> {
    let value = node.attr("val").unwrap_or_default();
    let mut rgb = match node.local() {
        "srgbClr" => color::from_hex(value)?,
        "sysClr" => color::from_hex(node.attr("lastClr").unwrap_or(if value == "window" { "FFFFFF" } else { "000000" }))?,
        "prstClr" => color::preset(value),
        "scrgbClr" => color::gamma(["r", "g", "b"].map(|name| number(node, name) / PERCENT * 255.0)),
        "hslClr" => color::from_hsl([number(node, "hue") / FULL_CIRCLE, number(node, "sat") / PERCENT, number(node, "lum") / PERCENT]),
        _ => return None,
    };
    let mut alpha = 1.0;
    for change in &node.children {
        let amount = change.attr("val").and_then(js::parse_int).unwrap_or(PERCENT) / PERCENT;
        match change.local() {
            "alpha" => alpha = amount,
            "alphaMod" => alpha *= amount,
            "alphaOff" => alpha += amount,
            name => rgb = color::modify(rgb, name, change.attr("val")),
        }
    }
    Some(Rgba { rgb: color::whole(rgb), alpha: alpha.clamp(0.0, 1.0) })
}

pub fn color_in(parent: Option<&Node>) -> Option<Rgba> {
    parent?.children.iter().find(|child| child.name.ends_with("Clr")).and_then(color_node)
}

fn gradient<'a>(node: &Node) -> Option<Fill<'a>> {
    let mut stops: Vec<(f64, Rgba)> = node.child("a:gsLst")?.named("a:gs").filter_map(|stop| Some((number(stop, "pos") / 1000.0, color_in(Some(stop))?))).collect();
    stops.sort_by(|left, right| left.0.total_cmp(&right.0));
    if let [only] = stops[..] {
        return Some(Fill::Solid(only.1));
    }
    let angle = node.child("a:lin").and_then(|line| line.attr("ang")).and_then(js::parse_int).unwrap_or(USUAL_ANGLE) / ANGLE_UNITS;
    (!stops.is_empty()).then(|| Fill::Stops { stops, angle: node.child("a:path").is_none().then_some((angle + 90.0).round() % 360.0) })
}

pub fn fill_in(parent: Option<&Node>) -> Option<Fill<'_>> {
    parent?.children.iter().find_map(|node| match node.local() {
        "noFill" => Some(Some(Fill::None)),
        "solidFill" => Some(color_in(Some(node)).map(Fill::Solid)),
        "gradFill" => Some(gradient(node)),
        "blipFill" => Some(photo_source(Some(node)).map(Fill::Picture)),
        "pattFill" => Some(color_in(node.child("a:fgClr")).map(Fill::Solid)),
        _ => None,
    })?
}

pub fn line_in(properties: Option<&Node>) -> Option<Line> {
    let line = properties?.child("a:ln")?;
    let Some(Fill::Solid(color)) = fill_in(Some(line)) else { return None };
    let dash = line.child("a:prstDash").and_then(|dash| dash.attr("val")).unwrap_or_default().to_ascii_lowercase();
    let end = |name: &str| line.child(name).and_then(|end| end.attr("type")).is_some_and(|kind| kind != "none");
    let dash = if dash.contains("dot") { Dash::Dotted } else if dash.contains("dash") { Dash::Dashed } else { Dash::Solid };
    let width = line.attr("w").and_then(js::parse_int).map_or(1.0, |width| width / EMU_PER_POINT);
    Some(Line { color, width, dash, ends: [end("a:headEnd"), end("a:tailEnd")] })
}
