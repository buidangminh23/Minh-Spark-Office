use super::color::{color, color_node, paint, Color, Paint};
use super::context::Context;
use super::picture::{extent, is_on, placement};
use crate::json::Attrs;
use crate::units::{number, EMU_PER_PX};
use crate::xml::{parse_number, Element};
use serde_json::{json, Map, Value};

const EMU_PER_PT: f64 = 12_700.0;
const ALPHA: f64 = 100_000.0;
const FILLS: [&str; 6] = ["noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill"];
const LAST_PARTS: [&str; 5] = ["ln", "effectLst", "effectDag", "scene3d", "sp3d"];
const GROUP_PARTS: [&str; 8] = ["cNvPr", "nvGrpSpPr", "cNvGrpSpPr", "grpSpPr", "bg", "whole", "extLst", "cNvFrPr"];
const ANCHOR_PARTS: [&str; 8] = ["simplePos", "positionH", "positionV", "wrapNone", "wrapSquare", "wrapTight", "wrapThrough", "wrapTopAndBottom"];
const ANCHOR_ATTRIBUTES: [&str; 10] = ["distT", "distB", "distL", "distR", "simplePos", "relativeHeight", "behindDoc", "locked", "layoutInCell", "allowOverlap"];
const TEXT_PARTS: [&str; 5] = ["tbl", "drawing", "pict", "object", "numPr"];

pub fn is_group(element: &Element) -> bool {
    matches!(element.local(), "wgp" | "grpSp" | "wpc" | "spTree")
}

pub fn is_shape(element: &Element) -> bool {
    matches!(element.local(), "wsp" | "sp" | "cxnSp")
}

pub fn text_of(shape: &Element) -> Option<&Element> {
    let content = shape.child("txbx")?.child("txbxContent")?;
    let written = content.descendants("t").iter().any(|text| !text.text().trim().is_empty());
    (written || TEXT_PARTS.iter().any(|name| content.find(name).is_some())).then_some(content)
}

fn tree(name: &str, attrs: Attrs, children: Vec<Value>) -> Value {
    json!({ "name": name, "attrs": attrs, "children": children, "text": "" })
}

fn plain_attrs(element: &Element) -> Attrs {
    element.attrs.iter().filter(|entry| !entry.0.contains(':') && &*entry.0 != "xmlns").map(|entry| (entry.0.to_string(), Value::from(&*entry.1))).collect()
}

fn color_tree(color: &Color) -> Value {
    let alpha = if color.is_solid() { Vec::new() } else { vec![tree("a:alpha", crate::json::attrs([("val", ((color.alpha * ALPHA).round() as i64).to_string().into())]), Vec::new())] };
    tree("a:srgbClr", crate::json::attrs([("val", color.hex().into())]), alpha)
}

fn solid(color: Option<&Color>) -> Value {
    match color {
        Some(color) => tree("a:solidFill", Map::new(), vec![color_tree(color)]),
        None => tree("a:noFill", Map::new(), Vec::new()),
    }
}

fn is_named(node: &Value, names: &[&str]) -> bool {
    node["name"].as_str().and_then(|name| name.strip_prefix("a:")).is_some_and(|name| names.contains(&name))
}

fn place(children: &mut Vec<Value>, item: Value, before: &[&str]) {
    let at = children.iter().position(|other| is_named(other, before)).unwrap_or(children.len());
    children.insert(at, item);
}

fn with_paint(mut children: Vec<Value>, paint: &Paint) -> Vec<Value> {
    if !children.iter().any(|child| is_named(child, &FILLS)) {
        place(&mut children, solid(paint.fill.as_ref()), &LAST_PARTS);
    }
    if !children.iter().any(|child| is_named(child, &["ln"])) {
        place(&mut children, tree("a:ln", Map::new(), Vec::new()), &LAST_PARTS[1..]);
    }
    let Some(line) = children.iter_mut().find(|child| is_named(child, &["ln"])) else { return children };
    if let Some(parts) = line["children"].as_array_mut().filter(|parts| !parts.iter().any(|part| is_named(part, &FILLS))) {
        parts.insert(0, solid(paint.stroke.as_ref().map(|stroke| &stroke.color)));
    }
    if let Some(stroke) = paint.stroke.as_ref().filter(|_| line["attrs"]["w"].is_null()) {
        line["attrs"]["w"] = ((stroke.width * EMU_PER_PT).round() as i64).to_string().into();
    }
    children
}

fn copied(element: &Element) -> Value {
    let children: Vec<Value> = element.elements().map(copied).collect();
    let text = if children.is_empty() { element.text().trim().to_owned() } else { String::new() };
    json!({ "name": element.local(), "attrs": plain_attrs(element), "children": children, "text": text })
}

fn anchor(holder: &Element) -> Option<Value> {
    let parts: Vec<&Element> = holder.elements().filter(|part| ANCHOR_PARTS.contains(&part.local())).collect();
    let placed = |name: &str| parts.iter().find(|part| part.is(name)).is_some_and(|part| part.elements().any(|own| own.is("posOffset") || own.is("align")));
    if !placed("positionH") || !placed("positionV") {
        return None;
    }
    let attrs: Attrs = ANCHOR_ATTRIBUTES.iter().filter_map(|name| holder.get(name).map(|value| ((*name).to_owned(), Value::from(value)))).collect();
    Some(json!({ "name": "anchor", "attrs": attrs, "children": parts.into_iter().map(copied).collect::<Vec<_>>(), "text": "" }))
}

fn size_tree(width: f64, height: f64) -> Value {
    let pair = |name: &str, first: (&str, f64), second: (&str, f64)| {
        let entry = |(name, value): (&str, f64)| (name.to_owned(), Value::from((value as i64).to_string()));
        tree(name, Map::from_iter([entry(first), entry(second)]), Vec::new())
    };
    let (zero, size) = (("x", 0.0), ("cx", width));
    tree("a:xfrm", Map::new(), vec![pair("a:off", zero, ("y", 0.0)), pair("a:ext", size, ("cy", height)), pair("a:chOff", zero, ("y", 0.0)), pair("a:chExt", size, ("cy", height))])
}

pub struct Modelled<'a> {
    pub shape: Attrs,
    pub texts: Vec<&'a Element>,
    pub anchored: bool,
}

impl<'c> Context<'c> {
    fn cleaned(&mut self, element: &Element) -> Option<Value> {
        if !element.name.starts_with("a:") || element.is("extLst") {
            return None;
        }
        let mut attrs = plain_attrs(element);
        if element.is("blip") {
            let media = element.get("r:embed").or_else(|| element.get("r:link")).and_then(|id| self.media(id))?;
            attrs.insert("r:embed".to_owned(), media.into());
        }
        let children: Vec<Value> = element.elements().filter_map(|child| self.cleaned(child)).collect();
        if element.is("schemeClr") {
            let bare = Element { children: Vec::new(), ..element.clone() };
            let hex = color_node(&bare, &self.styles.theme).map_or_else(|| "000000".to_owned(), |color| color.hex());
            return Some(tree("a:srgbClr", crate::json::attrs([("val", hex.into())]), children));
        }
        if element.is("blipFill") && !children.iter().any(|child| is_named(child, &["blip"])) {
            return Some(tree("a:noFill", Map::new(), Vec::new()));
        }
        Some(tree(&element.name, attrs, children))
    }

    fn cleaned_parts(&mut self, parent: Option<&Element>) -> Vec<Value> {
        parent.into_iter().flat_map(Element::elements).filter_map(|child| self.cleaned(child)).collect()
    }

    fn shape_tree<'a>(&mut self, node: &'a Element, texts: &mut Vec<&'a Element>) -> Value {
        let mut attrs = Map::new();
        if let Some(content) = text_of(node) {
            texts.push(content);
            attrs.insert("member".to_owned(), texts.len().to_string().into());
        }
        if node.child("cNvCnPr").is_some() {
            attrs.insert("connector".to_owned(), "1".into());
        }
        let paint = paint(node, &self.styles.theme);
        let mut children = vec![tree("spPr", Map::new(), with_paint(self.cleaned_parts(node.child("spPr")), &paint))];
        if let Some(font) = color(node.child("style").and_then(|style| style.child("fontRef")), &self.styles.theme) {
            children.push(tree("style", Map::new(), vec![tree("a:fontRef", crate::json::attrs([("idx", "minor".into())]), vec![color_tree(&font)])]));
        }
        let body = node.child("bodyPr");
        children.push(tree("bodyPr", body.map(plain_attrs).unwrap_or_default(), self.cleaned_parts(body)));
        tree("wsp", attrs, children)
    }

    fn picture_tree(&mut self, node: &Element) -> Option<Value> {
        let fill = self.cleaned_parts(node.child("blipFill"));
        if !fill.iter().any(|part| is_named(part, &["blip"])) {
            return None;
        }
        let shape = self.cleaned_parts(node.child("spPr"));
        Some(tree("pic", Map::new(), vec![tree("blipFill", Map::new(), fill), tree("spPr", Map::new(), shape)]))
    }

    fn drawn_tree<'a>(&mut self, node: &'a Element, texts: &mut Vec<&'a Element>) -> Option<Value> {
        if is_group(node) {
            let frame = node.child("grpSpPr").and_then(|own| own.child("xfrm")).and_then(|frame| self.cleaned(frame));
            let mut children = vec![tree("grpSpPr", Map::new(), frame.into_iter().collect())];
            children.extend(node.elements().filter(|child| !GROUP_PARTS.contains(&child.local())).filter_map(|child| self.drawn_tree(child, texts)));
            return Some(tree("grpSp", Map::new(), children));
        }
        if node.is("pic") {
            return self.picture_tree(node);
        }
        is_shape(node).then(|| self.shape_tree(node, texts))
    }

    pub fn place_of(&self, holder: &Element, width: f64) -> Attrs {
        let mut out = crate::json::attrs([("attach", "own".into()), ("offsetX", 0.into()), ("offsetY", 0.into()), ("zIndex", 0.into())]);
        if !holder.is("anchor") {
            return out;
        }
        let at = placement(holder, width, (0.0, 0.0), self.room);
        for (name, value) in [("offsetX", at.x), ("offsetY", at.y), ("zIndex", at.layer)] {
            out.insert(name.to_owned(), number(value));
        }
        out.insert("attach".to_owned(), "next".into());
        if let Some(wrap) = at.wrap {
            out.insert("wrap".to_owned(), wrap.into());
        }
        if let Some(align) = at.align.filter(|align| *align != "inline") {
            out.insert("align".to_owned(), align.into());
        }
        if let Some(anchor) = anchor(holder) {
            out.insert("anchor".to_owned(), anchor);
        }
        out
    }

    pub fn modelled<'a>(&mut self, holder: &'a Element, root: &'a Element) -> Option<Modelled<'a>> {
        let info = holder.child("docPr");
        if is_on(info.and_then(|info| info.get("hidden"))) {
            return None;
        }
        let (width, height) = extent(holder.child("extent"));
        let mut texts = Vec::new();
        let mut drawn = self.drawn_tree(root, &mut texts)?;
        if is_group(root) {
            drawn["name"] = "wgp".into();
            if drawn["children"][0]["children"].as_array().is_some_and(Vec::is_empty) {
                drawn["children"][0]["children"] = json!([size_tree(width * EMU_PER_PX, height * EMU_PER_PX)]);
            }
        }
        let named = |name: &str| Value::from(info.and_then(|info| info.get(name)).unwrap_or_default());
        let place = self.place_of(holder, width);
        let shape = crate::json::attrs([("width", number(width)), ("height", number(height)), ("tree", drawn), ("place", Value::Object(place)), ("name", named("name")), ("alt", named("descr"))]);
        Some(Modelled { shape, texts, anchored: holder.is("anchor") })
    }
}

pub fn emu(node: Option<&Element>, name: &str) -> f64 {
    node.and_then(|node| node.get(name)).and_then(parse_number).unwrap_or(0.0)
}
