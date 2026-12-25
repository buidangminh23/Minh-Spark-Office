use crate::node::Node;
use office_deck::xml;
use serde_json::{Map, Value as Json};

const MAX_SIZE: f64 = 20_000.0;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_DEPTH: usize = 40;
const MAX_NODES: usize = 20_000;
const KEY: &str = "wordShape";
const ANGLE_SLACK: f32 = 0.05;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeWrap {
    Block,
    Square,
    Band,
    Front,
    Behind,
}

#[derive(Clone, Debug)]
pub struct Shape {
    pub size: (f32, f32),
    pub tree: xml::Node,
    pub wrap: ShapeWrap,
    pub align: String,
    pub shift: (f32, f32),
    pub in_row: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Area {
    pub member: usize,
    pub place: [f32; 4],
    pub angle: f32,
    pub padding: [f32; 4],
    pub anchor: String,
    pub grows: bool,
    pub color: String,
    pub vertical: bool,
}

fn stored(node: &Node) -> Option<Map<String, Json>> {
    let text = node.word(KEY).filter(|text| text.len() <= MAX_BYTES)?;
    match serde_json::from_str(&text).ok()? {
        Json::Object(fields) => Some(fields),
        _ => None,
    }
}

fn tree(value: &Json, depth: usize, count: &mut usize) -> Option<xml::Node> {
    *count += 1;
    if depth > MAX_DEPTH || *count > MAX_NODES {
        return None;
    }
    let attrs = value.get("attrs")?.as_object()?.iter().filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_owned()))).collect();
    let children = value.get("children")?.as_array()?.iter().map(|child| tree(child, depth + 1, count)).collect::<Option<_>>()?;
    Some(xml::Node { name: value.get("name")?.as_str()?.to_owned(), attrs, children, text: String::new() })
}

fn number(fields: &Json, key: &str) -> f32 {
    fields.get(key).and_then(Json::as_f64).filter(|value| value.abs() <= MAX_SIZE).unwrap_or(0.0) as f32
}

fn side(fields: &Map<String, Json>, key: &str) -> Option<f32> {
    fields.get(key)?.as_f64().filter(|side| (0.0..=MAX_SIZE).contains(side)).map(|side| side as f32)
}

impl Shape {
    pub fn of(node: &Node) -> Option<Self> {
        let fields = stored(node)?;
        let size = (side(&fields, "width")?, side(&fields, "height")?);
        let tree = tree(fields.get("tree")?, 0, &mut 0).filter(|tree| matches!(tree.name.as_str(), "wsp" | "wgp"))?;
        let place = fields.get("place").unwrap_or(&Json::Null);
        let word = |key: &str| place.get(key).and_then(Json::as_str).unwrap_or_default();
        let wrap = match word("wrap") {
            "" => ShapeWrap::Block,
            "topBottom" => ShapeWrap::Band,
            "front" => ShapeWrap::Front,
            "behind" => ShapeWrap::Behind,
            _ => ShapeWrap::Square,
        };
        let in_row = wrap == ShapeWrap::Block && place.get("row") == Some(&Json::Bool(true));
        Some(Self { size, tree, wrap, align: word("align").to_owned(), shift: (number(place, "offsetX"), number(place, "offsetY")), in_row })
    }

    pub fn is_single(&self) -> bool {
        self.tree.name == "wsp"
    }

    pub fn moved(node: &Node, (x, y): (i64, i64)) -> Option<String> {
        let mut fields = stored(node)?;
        let place = fields.get_mut("place")?.as_object_mut()?;
        place.get("wrap").filter(|wrap| wrap.as_str().is_some_and(|wrap| !wrap.is_empty()))?;
        place.remove("anchor");
        place.insert("offsetX".to_owned(), x.into());
        place.insert("offsetY".to_owned(), y.into());
        serde_json::to_string(&fields).ok()
    }
}

impl Area {
    pub fn of(node: &Node) -> Option<Self> {
        let fields = Json::Object(stored(node)?);
        let known = |key: &str| fields.get(key).and_then(Json::as_f64).filter(|value| value.abs() <= MAX_SIZE).map(|value| value as f32);
        let padding = fields.get("padding")?.as_array()?.iter().map(|side| side.as_f64().filter(|side| side.abs() <= MAX_SIZE).map(|side| side as f32)).collect::<Option<Vec<f32>>>()?;
        let word = |key: &str| fields.get(key).and_then(Json::as_str).unwrap_or_default().to_owned();
        let flag = |key: &str| fields.get(key) == Some(&Json::Bool(true));
        Some(Self {
            member: known("member")? as usize,
            place: [known("left")?, known("top")?, known("width")?, known("height")?],
            angle: known("angle")?,
            padding: padding.try_into().ok()?,
            anchor: word("anchor"),
            grows: flag("grows"),
            color: word("color"),
            vertical: flag("vertical"),
        })
    }

    pub fn clockwise(&self) -> Option<Option<bool>> {
        let angle = (self.angle + if self.vertical { 90.0 } else { 0.0 }).rem_euclid(360.0);
        let near = |wanted: f32| (angle - wanted).abs() < ANGLE_SLACK;
        match () {
            () if near(0.0) || near(360.0) => Some(None),
            () if near(90.0) => Some(Some(true)),
            () if near(270.0) => Some(Some(false)),
            () => None,
        }
    }

    pub fn lying(&self) -> (f32, f32, [f32; 4]) {
        let [_, _, width, height] = self.place;
        let [top, right, bottom, left] = self.padding;
        let padding = if self.vertical { [right, bottom, left, top] } else { self.padding };
        if self.vertical { (height, width, padding) } else { (width, height, padding) }
    }
}
