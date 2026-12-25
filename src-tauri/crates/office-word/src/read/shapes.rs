use super::areas::areas;
use super::art::art;
use super::color::paint;
use super::context::{Context, MAX_NESTING};
use super::inline::{Inline, Line, Piece};
use super::model::{emu, is_group, is_shape, text_of};
use super::picture::{extent, holder, is_on, placement, plain_box};
use crate::json::{self, attrs, Attrs, Mark};
use crate::svg;
use crate::units::number;
use crate::xml::Element;
use crate::Notice;
use serde_json::{json, Map, Value};

const TEXT_BOX: &str = "txbxContent";
const SPOT_CONTEXT: usize = 40;
const FULL_WIDTH: f64 = 92.0;
const LEAST_WIDTH: f64 = 15.0;

#[derive(Debug)]
pub enum Boxed {
    Plain(Value),
    Shape { shape: Attrs, content: Vec<Value>, single: bool, anchored: bool },
}

impl Boxed {
    pub fn is_inline(&self) -> bool {
        matches!(self, Self::Shape { anchored: false, .. })
    }

    pub fn is_anchored(&self) -> bool {
        matches!(self, Self::Shape { anchored: true, .. })
    }

    pub fn into_node(self, attach: &str, align: Option<&str>, row: bool, spot: Option<&Value>) -> Value {
        let (mut shape, content, single) = match self {
            Self::Plain(node) => return node,
            Self::Shape { shape, content, single, .. } => (shape, content, single),
        };
        if let Some(Value::Object(place)) = shape.get_mut("place") {
            place.insert("attach".to_owned(), attach.into());
            let extra = [("align", align.map(Value::from)), ("row", row.then_some(Value::from(true))), ("at", spot.cloned())];
            place.extend(extra.into_iter().filter_map(|(name, value)| value.map(|value| (name.to_owned(), value))));
        }
        json::node(if single { "textBox" } else { "shapeGroup" }, attrs([("wordShape", Value::Object(shape).to_string().into())]), content)
    }
}

pub fn spots(written: &[Vec<Inline>]) -> Vec<Value> {
    let mut before: Vec<u16> = Vec::new();
    let mut out = Vec::new();
    for inline in written.iter().flatten() {
        match &inline.piece {
            Piece::Text(text) => before.extend(text.encode_utf16()),
            Piece::Node(node) if json::kind(node) == "hardBreak" => before.push(u16::from(b'\n')),
            Piece::Node(node) if json::kind(node) != "bookmark" => before.push(0xfffc),
            Piece::Spot => {
                let tail = &before[before.len().saturating_sub(SPOT_CONTEXT)..];
                out.push(json!({ "offset": before.len(), "before": String::from_utf16_lossy(tail) }));
            }
            _ => {}
        }
    }
    out
}

fn preset(shape: &Element) -> &str {
    let properties = shape.child("spPr");
    if properties.is_some_and(|own| own.child("custGeom").is_some()) {
        return "custom";
    }
    properties.and_then(|own| own.child("prstGeom")).and_then(|own| own.get("prst")).unwrap_or("rect")
}

fn is_plain_frame(shape: &Element) -> bool {
    let upright = !matches!(shape.child("bodyPr").and_then(|body| body.get("vert")), Some("vert" | "vert270" | "eaVert"));
    is_shape(shape) && preset(shape) == "rect" && upright
}

impl Context<'_> {
    fn box_story(&mut self, content: &Element) -> Vec<Value> {
        if self.depth >= MAX_NESTING {
            self.notices.insert(Notice::DeepTables);
            return vec![super::regions::flat(content)];
        }
        self.depth += 1;
        let outer = (std::mem::take(&mut self.boxes), std::mem::take(&mut self.jumps));
        let story = self.story(content);
        (self.boxes, self.jumps) = outer;
        self.depth -= 1;
        story
    }

    fn frame_look(&self, holder: &Element, shape: &Element) -> Attrs {
        let paint = paint(shape, &self.styles.theme);
        let css = |color: Option<String>| Value::from(color.unwrap_or_else(|| "transparent".to_owned()));
        let mut out = attrs([("fill", css(paint.fill.map(|color| color.css()))), ("stroke", css(paint.stroke.map(|stroke| stroke.color.css())))]);
        let width = extent(holder.child("extent")).0;
        let percent = (width / self.room.content_width.max(1.0) * 100.0).round();
        if percent > 0.0 && percent < FULL_WIDTH {
            let at = placement(holder, width, (0.0, 0.0), self.room);
            let align = if holder.is("anchor") { at.side } else { "center" };
            out.insert("align".to_owned(), align.into());
            out.insert("boxWidth".to_owned(), crate::units::decimal(percent.max(LEAST_WIDTH)).into());
        }
        out
    }

    fn drawn(&self, holder: &Element, shape: &Element) -> Option<Piece> {
        let transform = shape.child("spPr").and_then(|own| own.child("xfrm"));
        if emu(transform, "rot") != 0.0 {
            return None;
        }
        let flip = |name: &str| is_on(transform.and_then(|own| own.get(name)));
        let size = extent(holder.child("extent"));
        let drawn = art(preset(shape), size, (flip("flipH"), flip("flipV")), &paint(shape, &self.styles.theme))?;
        let info = holder.child("docPr");
        let named = |name: &str| info.and_then(|info| info.get(name)).filter(|text| !text.is_empty());
        let alt = named("descr").or_else(|| named("title")).or_else(|| named("name")).unwrap_or_default();
        let mut out = attrs([("src", svg::url(&drawn.svg).into()), ("alt", alt.into()), ("width", number(drawn.size.0)), ("height", number(drawn.size.1))]);
        if holder.is("anchor") {
            placement(holder, size.0, drawn.corner, self.room).write(&mut out);
        }
        Some(Piece::Node(json::node("image", out, Vec::new())))
    }

    fn live(&mut self, holder: &Element, root: &Element) -> Option<Boxed> {
        let modelled = self.modelled(holder, root)?;
        let single = is_shape(root) && !modelled.texts.is_empty();
        let anchored = modelled.anchored;
        let mut content: Vec<Vec<Value>> = modelled.texts.iter().map(|text| self.box_story(text)).collect();
        let content = if single {
            content.pop().unwrap_or_default()
        } else {
            let areas = areas(root, extent(holder.child("extent")), &self.styles.theme);
            content.into_iter().zip(areas).map(|(story, area)| plain_box(story, attrs([("wordShape", area.to_string().into())]))).collect()
        };
        Some(Boxed::Shape { shape: modelled.shape, content, single, anchored })
    }

    fn shape(&mut self, holder: &Element, root: &Element, line: &mut Line) {
        if is_on(holder.child("docPr").and_then(|info| info.get("hidden"))) {
            return;
        }
        let text = text_of(root).filter(|_| is_plain_frame(root));
        if let Some(text) = text {
            let content = self.box_story(text);
            let look = self.frame_look(holder, root);
            self.boxes.push(Boxed::Plain(plain_box(content, look)));
            return;
        }
        if is_shape(root) && text_of(root).is_none() {
            if let Some(piece) = self.drawn(holder, root) {
                return line.push(piece, &[]);
            }
        }
        let Some(boxed) = self.live(holder, root) else { return };
        if boxed.is_inline() {
            line.push(Piece::Spot, &[]);
        }
        self.boxes.push(boxed);
    }

    fn loose_texts(&mut self, drawing: &Element) {
        for content in drawing.descendants_outside(TEXT_BOX, TEXT_BOX) {
            let story = self.box_story(content);
            self.boxes.push(Boxed::Plain(plain_box(story, Map::new())));
        }
    }

    pub fn drawing(&mut self, drawing: &Element, marks: &[Mark], line: &mut Line) {
        let holder = holder(drawing);
        let data = holder.and_then(|holder| holder.child("graphic")).and_then(|graphic| graphic.child("graphicData"));
        let root = data.and_then(|data| data.elements().find(|element| is_group(element) || is_shape(element)));
        if let (Some(holder), Some(root)) = (holder, root) {
            return self.shape(holder, root, line);
        }
        self.loose_texts(drawing);
        if let Some(piece) = self.picture(drawing).or_else(|| self.object_picture(drawing)) {
            line.push(piece, marks);
        }
        if drawing.is("pict") {
            self.vml_shapes(drawing).into_iter().for_each(|piece| line.push(piece, &[]));
        }
    }
}
