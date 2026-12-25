use super::frame::Frame;
use super::Writer;
use crate::json::kind;
use crate::xml::Element;
use serde_json::Value;

const OBJECT: u16 = 0xfffc;
const LEAST_WORDS: usize = 3;

fn units(node: &Value) -> Vec<u16> {
    match kind(node) {
        "text" => node["text"].as_str().unwrap_or_default().encode_utf16().collect(),
        "hardBreak" => vec![u16::from(b'\n')],
        "bookmark" => Vec::new(),
        _ => vec![OBJECT],
    }
}

fn spot(text: &[u16], shape: &Value) -> usize {
    let own: Value = serde_json::from_str(shape["attrs"]["wordShape"].as_str().unwrap_or_default()).unwrap_or_default();
    let at = &own["place"]["at"];
    let (Some(offset), Some(before)) = (at["offset"].as_u64(), at["before"].as_str()) else { return text.len() };
    if before.trim().is_empty() {
        return 0;
    }
    let offset = (offset as usize).min(text.len());
    let wanted: Vec<u16> = before.encode_utf16().collect();
    if text[..offset].ends_with(&wanted) {
        return offset;
    }
    for from in 0..wanted.len().saturating_sub(LEAST_WORDS).max(1) {
        let part = &wanted[from..];
        let ends = text.windows(part.len()).enumerate().filter(|window| window.1 == part).map(|window| window.0 + part.len());
        if let Some(end) = ends.min_by_key(|end| end.abs_diff(offset)) {
            return end;
        }
    }
    text.len()
}

fn cut(node: &Value, from: usize, to: usize) -> Value {
    let mut out = node.clone();
    if kind(node) == "text" {
        out["text"] = String::from_utf16_lossy(&units(node)[from..to]).into();
    }
    out
}

fn slice(nodes: &[Value], from: usize, to: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut at = 0;
    for node in nodes {
        let length = units(node).len();
        let (start, end) = (from.clamp(at, at + length), to.clamp(at, at + length));
        if start < end || (length == 0 && (from..to).contains(&at)) {
            out.push(cut(node, start - at, end - at));
        }
        at += length;
    }
    out
}

impl Writer<'_> {
    pub fn hosting(&mut self, nodes: &[Value], shapes: &[Value], frame: &Frame) -> Vec<Element> {
        if shapes.is_empty() {
            return self.inlines(nodes, frame);
        }
        let text: Vec<u16> = nodes.iter().flat_map(units).collect();
        let mut spots: Vec<(usize, &Value)> = shapes.iter().map(|shape| (spot(&text, shape), shape)).collect();
        spots.sort_by_key(|spot| spot.0);
        let mut out = Vec::new();
        let mut from = 0;
        for (at, shape) in spots {
            out.extend(self.inlines(&slice(nodes, from, at), frame));
            out.extend(self.shape(shape));
            from = at;
        }
        out.extend(self.inlines(&slice(nodes, from, usize::MAX), frame));
        out
    }
}
