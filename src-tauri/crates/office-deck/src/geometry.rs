use crate::guides::{arc_curves, Arc, Guides};
use crate::js::{self, Fields, Object};
use crate::xml::Node;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

const TONES: [&str; 5] = ["none", "lighten", "lightenLess", "darken", "darkenLess"];
const COMMANDS: [(&str, &str, usize); 4] = [("moveTo", "M", 1), ("lnTo", "L", 1), ("cubicBezTo", "C", 3), ("quadBezTo", "Q", 2)];
const MAX_INSET: f64 = 95.0;

pub type Adjustments = BTreeMap<String, f64>;

#[derive(Deserialize)]
struct RawPath {
    d: String,
    w: Option<f64>,
    h: Option<f64>,
    f: Option<String>,
    s: Option<u8>,
}

#[derive(Deserialize)]
pub struct RawGeometry {
    #[serde(default)]
    a: Vec<String>,
    #[serde(default)]
    g: Vec<String>,
    r: Option<String>,
    p: Vec<RawPath>,
}

fn presets() -> &'static HashMap<String, RawGeometry> {
    static PRESETS: OnceLock<HashMap<String, RawGeometry>> = OnceLock::new();
    PRESETS.get_or_init(|| serde_json::from_str(include_str!("../data/preset-shapes.json")).unwrap_or_default())
}

pub fn has_preset(name: &str) -> bool {
    presets().contains_key(name)
}

pub fn preset(name: &str, size: [f64; 2], adjustments: &Adjustments) -> Option<Object> {
    let raw = presets().get(name)?;
    let mut shape = evaluate(raw, size, adjustments)?;
    shape.put("prst", name);
    let known = |key: &String| raw.a.iter().any(|line| line.split(' ').next() == Some(key));
    let adjust: Object = adjustments.iter().filter(|(key, _)| known(key)).map(|(key, value)| (key.clone(), js::number(*value))).collect();
    if !adjust.is_empty() {
        shape.put("adjust", adjust);
    }
    Some(shape)
}

pub fn adjustments(node: Option<&Node>) -> Adjustments {
    let Some(list) = node.and_then(|node| node.child("a:avLst")) else { return Adjustments::new() };
    list.named("a:gd").filter_map(|guide| {
        let value = guide.attr("fmla")?.trim().strip_prefix("val")?.trim();
        let name = guide.attr("name").filter(|name| !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'))?;
        Some((name.to_owned(), js::parse_float(value).filter(|_| js::to_number(value).is_some() && !value.is_empty())?))
    }).collect()
}

pub fn custom(node: &Node, size: [f64; 2]) -> Option<Object> {
    let paths = node.child("a:pathLst")?.named("a:path").map(raw_path).collect();
    let side = |rect: &Node, name: &str| rect.attr(name).unwrap_or(name).to_owned();
    let raw = RawGeometry {
        a: guide_lines(node.child("a:avLst")),
        g: guide_lines(node.child("a:gdLst")),
        r: node.child("a:rect").map(|rect| ["l", "t", "r", "b"].map(|name| side(rect, name)).join(" ")),
        p: paths,
    };
    evaluate(&raw, size, &Adjustments::new())
}

fn guide_lines(list: Option<&Node>) -> Vec<String> {
    let line = |guide: &Node| {
        let formula: Vec<&str> = guide.attr("fmla").unwrap_or_default().split_whitespace().collect();
        format!("{} {}", guide.attr("name").unwrap_or_default(), formula.join(" "))
    };
    list.map(|list| list.named("a:gd").map(line).collect()).unwrap_or_default()
}

fn raw_path(path: &Node) -> RawPath {
    let size = |name: &str| path.attr(name).and_then(js::to_number).filter(|value| *value != 0.0);
    RawPath {
        d: path.children.iter().filter_map(raw_command).collect::<Vec<_>>().join("|"),
        w: size("w"),
        h: size("h"),
        f: path.attr("fill").map(str::to_owned),
        s: path.is_off("stroke").then_some(0),
    }
}

fn raw_command(node: &Node) -> Option<String> {
    let name = node.local();
    let attr = |node: &Node, key: &str| node.attr(key).unwrap_or("0").to_owned();
    if name == "close" {
        return Some("Z".to_owned());
    }
    if name == "arcTo" {
        return Some(format!("A {}", ["wR", "hR", "stAng", "swAng"].map(|key| attr(node, key)).join(" ")));
    }
    let (_, code, count) = COMMANDS.iter().find(|(command, _, _)| *command == name)?;
    let points: Vec<String> = node.named("a:pt").map(|point| format!("{} {}", attr(point, "x"), attr(point, "y"))).collect();
    (points.len() == *count).then(|| format!("{code} {}", points.join(" ")))
}

fn evaluate(raw: &RawGeometry, size: [f64; 2], adjustments: &Adjustments) -> Option<Object> {
    let size = size.map(|side| side.max(1.0));
    let mut guides = Guides::new(size[0], size[1]);
    for line in &raw.a {
        guides.define_all(std::slice::from_ref(line));
        let name = line.split(' ').next().unwrap_or_default();
        if let Some(value) = adjustments.get(name) {
            guides.set(name, *value);
        }
    }
    guides.define_all(&raw.g);
    let paths: Vec<Value> = raw.p.iter().filter_map(|path| shape_path(path, size, &guides)).map(Value::from).collect();
    if paths.is_empty() {
        return None;
    }
    let mut shape = Object::new();
    shape.put("paths", paths);
    shape.put_some("text", raw.r.as_deref().and_then(|rect| text_box(rect, size, &guides)));
    Some(shape)
}

fn text_box(rect: &str, [width, height]: [f64; 2], guides: &Guides) -> Option<Object> {
    let sides: Vec<f64> = rect.split(' ').map(|token| guides.value(token)).collect();
    let [left, top, right, bottom] = sides[..] else { return None };
    let sides = [("top", top / height * 100.0), ("right", 100.0 - right / width * 100.0), ("bottom", 100.0 - bottom / height * 100.0), ("left", left / width * 100.0)];
    let [top, right, bottom, left] = sides.map(|(_, value)| thousandth(value));
    if left + right >= MAX_INSET || top + bottom >= MAX_INSET || [top, right, bottom, left].iter().all(|side| *side == 0.0) {
        return None;
    }
    Some(sides.iter().map(|(name, value)| ((*name).to_owned(), js::number(thousandth(*value)))).collect())
}

fn thousandth(value: f64) -> f64 {
    let rounded = js::round_to(value, 1000.0);
    if rounded == 0.0 { 0.0 } else { rounded }
}

struct Pen<'a> {
    guides: &'a Guides,
    span: [f64; 2],
    cursor: [f64; 2],
    origin: [f64; 2],
    parts: Vec<String>,
}

fn shape_path(path: &RawPath, size: [f64; 2], guides: &Guides) -> Option<Object> {
    let span = [path.w.filter(|side| *side != 0.0).unwrap_or(size[0]), path.h.filter(|side| *side != 0.0).unwrap_or(size[1])];
    let mut pen = Pen { guides, span, cursor: [0.0; 2], origin: [0.0; 2], parts: Vec::new() };
    for command in path.d.split('|') {
        pen.draw(command);
    }
    if pen.parts.len() < 2 {
        return None;
    }
    let mut shape = Object::new();
    shape.put("d", pen.parts.concat());
    shape.put_some("tone", path.f.as_deref().filter(|tone| TONES.contains(tone)));
    if path.s == Some(0) {
        shape.put("outline", false);
    }
    Some(shape)
}

impl Pen<'_> {
    fn draw(&mut self, command: &str) {
        let mut tokens = command.split(' ');
        let code = tokens.next().unwrap_or_default();
        let numbers: Vec<f64> = tokens.map(|token| self.guides.value(token)).collect();
        let started = !self.parts.is_empty();
        if code == "Z" {
            if started {
                self.parts.push("Z".to_owned());
            }
            self.cursor = self.origin;
            return;
        }
        if code == "A" {
            return self.arc(&numbers);
        }
        let pairs: Vec<String> = numbers.as_chunks::<2>().0.iter().map(|pair| self.pair(pair)).collect();
        let Some(last) = pairs.last() else { return };
        self.cursor = [numbers[numbers.len() - 2], numbers[numbers.len() - 1]];
        if code == "M" {
            self.origin = self.cursor;
        }
        self.parts.push(if started { format!("{code}{}", pairs.join(" ")) } else { format!("M{last}") });
    }

    fn arc(&mut self, numbers: &[f64]) {
        let [rx, ry, start, sweep] = *numbers else { return };
        if rx <= 0.0 || ry <= 0.0 || self.parts.is_empty() {
            return;
        }
        for curve in arc_curves(self.cursor, &Arc { radius: [rx, ry], start, sweep }) {
            let pairs: Vec<String> = curve.as_chunks::<2>().0.iter().map(|pair| self.pair(pair)).collect();
            self.parts.push(format!("C{}", pairs.join(" ")));
            self.cursor = [curve[4], curve[5]];
        }
    }

    fn pair(&self, pair: &[f64]) -> String {
        let shown = |value: f64, span: f64| js::text_of(thousandth(value / span * 100.0));
        format!("{} {}", shown(pair[0], self.span[0]), shown(pair[1], self.span[1]))
    }
}

pub fn path_points(d: &str) -> Vec<[f64; 2]> {
    let mut points = Vec::new();
    for segment in d.split(|character: char| character.is_ascii_alphabetic()) {
        let numbers: Vec<f64> = segment.split([' ', ',']).filter(|token| !token.is_empty()).filter_map(js::to_number).collect();
        points.extend(numbers.as_chunks::<2>().0.iter().map(|pair| [pair[0], pair[1]]));
    }
    points
}

pub fn arrow_head(d: &str, at_end: bool, [width, height]: [f64; 2], size: f64) -> Option<String> {
    const NEAR: f64 = 0.5;
    let mut points: Vec<[f64; 2]> = path_points(d).into_iter().map(|[x, y]| [x / 100.0 * width, y / 100.0 * height]).collect();
    if at_end {
        points.reverse();
    }
    let tip = *points.first()?;
    let reach = |point: &[f64; 2]| (point[0] - tip[0]).hypot(point[1] - tip[1]);
    let from = points.iter().find(|point| reach(point) > NEAR)?;
    let length = reach(from);
    let (ux, uy) = ((tip[0] - from[0]) / length, (tip[1] - from[1]) / length);
    let write = |x: f64, y: f64| format!("{} {}", js::text_of(thousandth(x / width * 100.0)), js::text_of(thousandth(y / height * 100.0)));
    let base = [tip[0] - ux * size, tip[1] - uy * size];
    let half = size / 2.0;
    Some(format!("M{}L{}L{}Z", write(tip[0], tip[1]), write(base[0] - uy * half, base[1] + ux * half), write(base[0] + uy * half, base[1] - ux * half)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    #[test]
    fn every_preset_has_a_path() {
        assert!(presets().len() > 180);
        for name in presets().keys() {
            assert!(preset(name, [200.0, 100.0], &Adjustments::new()).is_some(), "{name}");
        }
    }

    #[test]
    fn custom_paths_scale_to_percent() {
        let root = parse("<a:custGeom><a:pathLst><a:path w=\"200\" h=\"100\"><a:moveTo><a:pt x=\"0\" y=\"0\"/></a:moveTo><a:lnTo><a:pt x=\"200\" y=\"50\"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>").expect("xml");
        let shape = custom(root.child("a:custGeom").expect("node"), [40.0, 40.0]).expect("shape");
        assert_eq!(shape["paths"][0]["d"], "M0 0L100 50Z");
    }
}
