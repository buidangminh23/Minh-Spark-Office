use super::context::{Context, Room};
use super::inline::Piece;
use crate::error::WordError;
use crate::json::{self, attrs, Attrs};
use crate::svg;
use crate::units::{number, EMU_PER_PX};
use crate::xml::{parse_number, Element};
use crate::Notice;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{Map, Value};

const PX_PER_PT: f64 = 1.0 / 0.75;
const DEGREE: f64 = 60_000.0;
const FULL_TURN: f64 = 360.0;
const CENTER_SHARE: f64 = 0.08;
const BASE_LAYER: f64 = 251_658_240.0;
const LAYER_STEP: f64 = 1024.0;
const MAX_LAYER: f64 = 500.0;
const TEXT_BOX: &str = "txbxContent";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Placement {
    pub wrap: Option<&'static str>,
    pub align: Option<&'static str>,
    pub free: bool,
    pub x: f64,
    pub y: f64,
    pub layer: f64,
    pub side: &'static str,
}

struct Axis<'a> {
    from: &'a str,
    offset: Option<f64>,
    align: String,
}

fn axis<'a>(holder: &'a Element, name: &str) -> Axis<'a> {
    let node = holder.child(name);
    let offset = node.and_then(|node| node.child("posOffset")).and_then(|offset| parse_number(&offset.text()));
    let align = node.and_then(|node| node.child("align")).map(|align| align.text().trim().to_owned()).unwrap_or_default();
    Axis { from: node.and_then(|node| node.get("relativeFrom")).unwrap_or_default(), offset: offset.map(|offset| offset / EMU_PER_PX), align }
}

fn across(axis: &Axis<'_>, width: f64, room: Room) -> f64 {
    let space = room.content_width - width;
    match axis.align.as_str() {
        "center" => space / 2.0,
        "right" | "outside" => space,
        "" => {
            let offset = axis.offset.unwrap_or(0.0);
            match axis.from {
                "page" | "leftMargin" | "insideMargin" => offset - room.margin_left,
                "rightMargin" | "outsideMargin" => offset + room.content_width,
                _ => offset,
            }
        }
        _ => 0.0,
    }
}

pub fn is_on(value: Option<&str>) -> bool {
    matches!(value, Some("1" | "true"))
}

pub fn placement(holder: &Element, width: f64, corner: (f64, f64), room: Room) -> Placement {
    let down = axis(holder, "positionV");
    let x = across(&axis(holder, "positionH"), width, room);
    let middle = x + width / 2.0;
    let left = middle < room.content_width / 2.0;
    let centered = (middle - room.content_width / 2.0).abs() < room.content_width * CENTER_SHARE;
    let side = if centered { "center" } else if left { "left" } else { "right" };
    let local = matches!(down.from, "paragraph" | "line") && down.offset.is_some();
    let y = (if local { down.offset.unwrap_or(0.0) } else { 0.0 } + corner.1).round();
    let at = (x + corner.0).round();
    let holds = |names: [&str; 3]| names.iter().any(|name| holder.child(name).is_some());
    if holder.child("wrapTopAndBottom").is_some() {
        return Placement { wrap: Some("topBottom"), align: Some("left"), x: at, y: y.max(0.0), side, ..Placement::default() };
    }
    if holds(["wrapSquare", "wrapTight", "wrapThrough"]) {
        let x = if left { at } else { (x + width - room.content_width).round() };
        return Placement { wrap: Some("square"), align: Some(if left { "left" } else { "right" }), x, y, side, ..Placement::default() };
    }
    if !local {
        return Placement { align: centered.then_some("center"), side, ..Placement::default() };
    }
    let layer = holder.get("relativeHeight").and_then(parse_number).unwrap_or(0.0);
    let layer = if layer >= BASE_LAYER { ((layer - BASE_LAYER) / LAYER_STEP).round() } else { layer };
    let behind = is_on(holder.get("behindDoc"));
    Placement { wrap: Some(if behind { "behind" } else { "front" }), align: Some("inline"), free: true, x: at, y, layer: layer.clamp(0.0, MAX_LAYER), side }
}

impl Placement {
    pub fn write(&self, out: &mut Attrs) {
        let mut set = |name: &str, value: Value| drop(out.insert(name.to_owned(), value));
        if let Some(align) = self.align {
            set("align", align.into());
        }
        let Some(wrap) = self.wrap else { return };
        set("wrap", wrap.into());
        if self.free {
            set("position", "column".into());
        }
        for (name, value) in [("offsetX", self.x), ("offsetY", self.y), ("zIndex", self.layer)] {
            if value != 0.0 {
                set(name, number(value));
            }
        }
    }
}

pub fn extent(holder: Option<&Element>) -> (f64, f64) {
    let side = |name: &str| holder.and_then(|holder| holder.get(name)).and_then(parse_number).unwrap_or(0.0).max(0.0) / EMU_PER_PX;
    (side("cx"), side("cy"))
}

pub fn holder(drawing: &Element) -> Option<&Element> {
    drawing.elements().find(|element| element.is("anchor") || element.is("inline"))
}

fn turned(drawing: &Element, out: &mut Attrs) {
    let transform = drawing.find("pic").and_then(|picture| picture.child("spPr")).and_then(|shape| shape.child("xfrm"));
    let Some(transform) = transform else { return };
    let angle = transform.get("rot").and_then(parse_number).unwrap_or(0.0) / DEGREE % FULL_TURN;
    if angle != 0.0 {
        out.insert("rotate".to_owned(), number((angle * 100.0).round() / 100.0));
    }
    for name in ["flipH", "flipV"] {
        if is_on(transform.get(name)) {
            out.insert(name.to_owned(), Value::from(true));
        }
    }
}

fn mime(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" | "jpe" | "jfif" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

fn vml_size(style: &str, name: &str) -> f64 {
    let value = style.split(';').filter_map(|entry| entry.split_once(':')).find(|entry| entry.0.trim() == name).map(|entry| entry.1.trim());
    value.and_then(|value| value.strip_suffix("pt")).and_then(parse_number).map_or(0.0, |points| points * PX_PER_PT)
}

struct Frame {
    width: f64,
    height: f64,
    alt: String,
}

fn frame(drawing: &Element) -> Frame {
    let known = drawing.find("extent");
    let style = drawing.find("shape").and_then(|shape| shape.get("style")).unwrap_or_default();
    let (width, height) = if known.is_some() { extent(known) } else { (vml_size(style, "width"), 0.0) };
    let info = drawing.find("docPr");
    let alt = info.and_then(|info| info.get("descr").or_else(|| info.get("title"))).unwrap_or_default().to_owned();
    Frame { width: width.round(), height: height.round(), alt }
}

fn natural_ratio(bytes: &[u8]) -> Option<f64> {
    let (width, height) = crate::raster::size(bytes)?;
    (width > 0.0 && height > 0.0).then_some(height / width)
}

fn is_stretched(frame: &Frame, ratio: Option<f64>) -> bool {
    const TOLERANCE: f64 = 2.0;
    ratio.is_some_and(|ratio| frame.width > 0.0 && frame.height > 0.0 && (frame.width * ratio - frame.height).abs() > TOLERANCE)
}

impl Context<'_> {
    pub fn picture_bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        match self.package.part(path) {
            Ok(bytes) => bytes,
            Err(WordError::TooLarge | WordError::Zip(_) | WordError::Io(_)) => {
                self.notices.insert(Notice::MissingPictures);
                None
            }
            Err(_) => None,
        }
    }

    pub fn media(&mut self, id: &str) -> Option<String> {
        let relation = self.relations.get(id)?.clone();
        if relation.external {
            self.notices.insert(Notice::LinkedPictures);
            return Some(svg::linked(&relation.target, "", (0.0, 0.0)));
        }
        let path = self.relations.path(&relation);
        let mime = mime(&path)?;
        let bytes = self.picture_bytes(&path)?;
        Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }

    fn picture_source(&mut self, id: &str, frame: &Frame) -> Option<(String, bool)> {
        let relation = self.relations.get(id)?.clone();
        let size = (frame.width, frame.height);
        if relation.external {
            self.notices.insert(Notice::LinkedPictures);
            return Some((svg::linked(&relation.target, &frame.alt, size), false));
        }
        let path = self.relations.path(&relation);
        let found = mime(&path).and_then(|mime| self.picture_bytes(&path).map(|bytes| (mime, bytes)));
        let Some((mime, bytes)) = found else {
            self.notices.insert(Notice::MissingPictures);
            return Some((svg::missing(&relation.target, &frame.alt, size), false));
        };
        let stretched = is_stretched(frame, natural_ratio(&bytes));
        Some((format!("data:{mime};base64,{}", STANDARD.encode(bytes)), stretched))
    }

    pub fn picture(&mut self, drawing: &Element) -> Option<Piece> {
        let blip = drawing.descendants_outside("blip", TEXT_BOX).into_iter().next();
        let data = drawing.descendants_outside("imagedata", TEXT_BOX).into_iter().next();
        let ids = match blip {
            Some(blip) => [blip.find("svgBlip").and_then(|vector| vector.get("r:embed")), blip.get("r:embed"), blip.get("r:link")],
            None => [data?.get("r:id"), data?.get("r:href"), None],
        };
        let id = ids.into_iter().flatten().find(|id| self.relations.get(id).is_some())?;
        let frame = frame(drawing);
        let (source, stretched) = self.picture_source(id, &frame)?;
        Some(self.image(drawing, source, (frame.width, if stretched { frame.height } else { 0.0 }), &frame.alt))
    }

    pub fn image(&self, drawing: &Element, source: String, size: (f64, f64), alt: &str) -> Piece {
        let mut out = attrs([("src", Value::from(source)), ("alt", Value::from(alt))]);
        for (name, value) in [("width", size.0), ("height", size.1)] {
            if value > 0.0 {
                out.insert(name.to_owned(), number(value));
            }
        }
        if let Some(anchor) = holder(drawing).filter(|holder| holder.is("anchor")) {
            placement(anchor, extent(anchor.child("extent")).0, (0.0, 0.0), self.room).write(&mut out);
        }
        turned(drawing, &mut out);
        Piece::Node(json::node("image", out, Vec::new()))
    }

    pub fn object_picture(&mut self, drawing: &Element) -> Option<Piece> {
        let charted = |data: &&Element| data.elements().any(|own| own.is("chart") || own.is("relIds"));
        drawing.descendants_outside("graphicData", TEXT_BOX).into_iter().find(charted)?;
        let info = drawing.find("docPr");
        if is_on(info.and_then(|info| info.get("hidden"))) {
            return None;
        }
        let (width, height) = extent(drawing.find("extent"));
        let size = (width.round(), height.round());
        let named = |name: &str| info.and_then(|info| info.get(name)).filter(|text| !text.is_empty());
        let alt = named("descr").or_else(|| named("name")).unwrap_or_default().to_owned();
        self.notices.insert(Notice::DrawnObjects);
        Some(self.image(drawing, svg::missing("", &alt, size), (size.0, 0.0), &alt))
    }
}

pub fn plain_box(content: Vec<Value>, look: Map<String, Value>) -> Value {
    json::node("textBox", look, if content.is_empty() { vec![json::paragraph()] } else { content })
}
