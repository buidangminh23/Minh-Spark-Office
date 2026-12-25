use super::env::Env;
use super::frame::{Frame, Transform};
use super::placeholder::Slot;
use super::text::{self, Body, Context};
use super::text_fields::{self, Defaults};
use crate::color::Rgba;
use crate::geometry;
use crate::js::{self, Fields, Object};
use crate::shape_names;
use crate::theme::{Fill, Line, EMU_PER_POINT};
use crate::xml::Node;
use serde_json::Value;

const TITLE_SIZE: f64 = 44.0;
const TEXT_SIZE: f64 = 18.0;
const MIN_LINE: f64 = 0.5;
const MASKS: [(&str, &str); 5] = [("ellipse", "circle"), ("roundRect", "rounded"), ("hexagon", "hexagon"), ("star5", "star"), ("diamond", "diamond")];

pub fn mask(preset: Option<&str>) -> Option<&'static str> {
    MASKS.iter().find(|(name, _)| Some(*name) == preset).map(|(_, mask)| *mask)
}

pub struct Place<'a> {
    pub transform: &'a Transform,
    pub group: Option<&'a str>,
    pub skip_placeholders: bool,
}

struct Shape<'a> {
    env: &'a Env<'a>,
    node: &'a Node,
    properties: Option<&'a Node>,
    slot: Option<Slot>,
    frame: Frame,
    group: Option<&'a str>,
    preset: Option<&'a str>,
}

struct Style {
    fill: Option<Fill>,
    line: Option<Line>,
    font: Option<Rgba>,
}

fn is_connector(preset: &str) -> bool {
    ["bentConnector", "curvedConnector"].iter().any(|name| preset.strip_prefix(name).is_some_and(|digit| digit.len() == 1 && digit.as_bytes()[0].is_ascii_digit()))
}

pub fn read(node: &Node, env: &Env, place: &Place) -> Vec<Object> {
    let connector = node.name == "p:cxnSp";
    let slot = Slot::read(node, if connector { "p:nvCxnSpPr" } else { "p:nvSpPr" });
    if slot.is_some() && place.skip_placeholders {
        return Vec::new();
    }
    let properties = node.child("p:spPr");
    let own = Frame::read(properties.and_then(|node| node.child("a:xfrm")));
    let Some(frame) = own.or_else(|| env.inherited_frame(slot.as_ref()?)) else { return Vec::new() };
    let preset = properties.and_then(|node| node.child("a:prstGeom")).and_then(|node| node.attr("prst"));
    let shape = Shape { env, node, properties, slot, frame: place.transform.apply(frame), group: place.group, preset };
    let style = shape.style();
    let bent = preset.is_some_and(is_connector);
    let elbow = bent && shape.frame.cx.min(shape.frame.cy) > EMU_PER_POINT;
    if !elbow && (connector || bent || matches!(preset, Some("line" | "straightConnector1"))) {
        let shown = !style.line.as_ref().is_some_and(|line| line.none);
        return shown.then(|| shape.straight_line(style.line.as_ref())).into_iter().collect();
    }
    shape.elements(style)
}

impl Shape<'_> {
    fn style(&self) -> Style {
        let palette = &self.env.palette;
        let style = self.node.child("p:style");
        let reference = |name: &str| {
            let node = style.and_then(|style| style.child(name));
            (palette.color_in(node), node.and_then(|node| node.attr("idx")).and_then(js::parse_int).unwrap_or(0.0))
        };
        let ((fill_color, fill_index), (line_color, line_index), (font, _)) = (reference("a:fillRef"), reference("a:lnRef"), reference("a:fontRef"));
        let own_fill = palette.with_placeholder(fill_color).fill(self.properties);
        let widths = &palette.theme.line_widths;
        let theme_width = widths.get((line_index - 1.0).max(0.0) as usize).copied().unwrap_or(1.0);
        let own_line = palette.with_placeholder(line_color).line(self.properties.and_then(|node| node.child("a:ln")));
        let own_line = own_line.map(|line| Line { width: line.width.or(Some(theme_width)), ..line });
        let line = match own_line {
            Some(line) if line.color.is_some() || line.none => Some(line),
            line if line_color.is_some() && line_index > 0.0 => {
                let line = line.unwrap_or(Line { width: Some(theme_width), ..Line::default() });
                Some(Line { color: line_color, ..line })
            }
            line => line,
        };
        Style { fill: own_fill.or_else(|| fill_color.filter(|_| fill_index > 0.0).map(Fill::Solid)), line, font }
    }

    fn straight_line(&self, line: Option<&Line>) -> Object {
        const MIN_THICKNESS: f64 = 12.0;
        let [canvas_x, canvas_y] = self.env.shared.canvas;
        let scale = [canvas_x / self.env.shared.slide[0], canvas_y / self.env.shared.slide[1]];
        let Frame { x, y, cx, cy, rotation, flip_h, flip_v } = self.frame;
        let ends = |start: f64, size: f64, flip: bool, scale: f64| if flip { ((start + size) * scale, start * scale) } else { (start * scale, (start + size) * scale) };
        let ((x1, x2), (y1, y2)) = (ends(x, cx, flip_h, scale[0]), ends(y, cy, flip_v, scale[1]));
        let length = (x2 - x1).hypot(y2 - y1).max(1.0);
        let width = (line.and_then(|line| line.width).unwrap_or(1.0) * self.env.points_to_canvas()).max(MIN_LINE);
        let thickness = (width * 4.0).max(MIN_THICKNESS);
        let (head, tail) = line.map_or((false, false), |line| (line.head, line.tail));
        let turn = if head && !tail { 180.0 } else { 0.0 };
        let angle = (y2 - y1).atan2(x2 - x1).to_degrees() + rotation + turn;
        let mut element = Object::new();
        element.put("id", self.env.element_id());
        element.put("type", "shape");
        element.put("shapeType", if head && tail { "double-arrow-line" } else if head || tail { "arrow-line" } else { "line" });
        let boxed = [("x", (x1 + x2 - length) / 2.0, canvas_x), ("y", (y1 + y2 - thickness) / 2.0, canvas_y), ("width", length, canvas_x), ("height", thickness, canvas_y)];
        for (name, value, whole) in boxed {
            element.put_number(name, js::hundredth(value / whole * 100.0));
        }
        element.put_number("rotation", js::tenth(angle.rem_euclid(360.0)));
        element.put("stroke", line.and_then(|line| line.color).map_or("#000000".to_owned(), |color| color.css()));
        element.put_number("strokeWidth", js::tenth(width));
        element.put("borderStyle", line.and_then(|line| line.dash).unwrap_or("solid"));
        element.put_some("groupId", self.group);
        element
    }

    fn is_text_box(&self) -> bool {
        self.node.path(&["p:nvSpPr", "p:cNvSpPr"]).is_some_and(|node| node.is_on("txBox"))
    }

    fn body(&self, font: Option<Rgba>) -> Option<Body> {
        let shape_color = font.filter(|_| !self.is_text_box() && self.slot.is_none()).map(|color| color.css());
        text::read(self.node.child("p:txBody"), &Context { env: self.env, slot: self.slot.as_ref(), shape_color })
    }

    fn put_text(&self, element: &mut Object, body: &Body, boxed: bool) {
        let title = self.slot.as_ref().is_some_and(Slot::is_title);
        let centered = boxed && !self.is_text_box() && self.slot.is_none();
        let defaults = Defaults { size: if title { TITLE_SIZE } else { TEXT_SIZE }, align: if centered { "center" } else { "left" } };
        text_fields::write(element, body, self.env, &defaults);
        let anchored = self.node.path(&["p:txBody", "a:bodyPr"]).is_some_and(|node| node.attr("anchor").is_some_and(|anchor| !anchor.is_empty()));
        if centered && !anchored {
            element.put("verticalAlign", "middle");
        }
    }

    fn elements(&self, style: Style) -> Vec<Object> {
        let body = self.body(style.font);
        if let Some(Fill::Picture(id)) = &style.fill {
            if let Some(source) = self.env.picture(Some(id)) {
                return self.picture(source, body.as_ref());
            }
        }
        let line = style.line.as_ref();
        let stroke = line.filter(|line| !line.none).and_then(|line| line.color);
        let fill = style.fill.as_ref().filter(|fill| matches!(fill, Fill::Solid(_) | Fill::Gradient(_)));
        let shape = self.geometry(line);
        if fill.is_none() && stroke.is_none() && shape.is_none() && matches!(self.preset, None | Some("rect")) {
            return body.map(|body| self.text_box(&body)).into_iter().collect();
        }
        let mut element = self.env.placed("shape", &self.frame, self.group);
        self.put_geometry(&mut element, shape);
        self.put_flips(&mut element);
        put_fill(&mut element, fill);
        element.put("stroke", stroke.map_or("transparent".to_owned(), |color| color.css()));
        let width = stroke.map_or(0.0, |_| js::tenth(line.and_then(|line| line.width).unwrap_or(1.0) * self.env.points_to_canvas()).max(MIN_LINE));
        element.put_number("strokeWidth", width);
        element.put("borderStyle", line.and_then(|line| line.dash).unwrap_or("solid"));
        put_shadow(&mut element, self.properties, self.env);
        if let Some(body) = &body {
            self.put_text(&mut element, body, true);
        }
        vec![element]
    }

    fn text_box(&self, body: &Body) -> Object {
        let mut element = self.env.placed("text", &self.frame, self.group);
        self.put_text(&mut element, body, false);
        if let Some(slot) = &self.slot {
            element.put("isTitle", slot.is_title());
        }
        element
    }

    fn put_flips(&self, element: &mut Object) {
        element.put_flag("flipH", self.frame.flip_h);
        element.put_flag("flipV", self.frame.flip_v);
    }

    fn picture(&self, source: String, body: Option<&Body>) -> Vec<Object> {
        let own_group = body.filter(|_| self.group.is_none()).map(|_| self.env.group_id());
        let group = self.group.or(own_group.as_deref());
        let mut picture = self.env.placed("image", &self.frame, group);
        picture.put("src", source);
        picture.put("objectFit", "fill");
        picture.put("borderRadius", 0);
        picture.put("shapeShadow", false);
        self.put_flips(&mut picture);
        picture.put_some("imageMask", mask(self.preset));
        let caption = body.map(|body| {
            let mut caption = self.env.placed("text", &self.frame, group);
            self.put_text(&mut caption, body, true);
            caption
        });
        std::iter::once(picture).chain(caption).collect()
    }

    fn geometry(&self, line: Option<&Line>) -> Option<Object> {
        if self.preset == Some("rect") {
            return None;
        }
        let size = [self.frame.cx, self.frame.cy];
        let custom = self.properties.and_then(|node| node.child("a:custGeom")).and_then(|node| geometry::custom(node, size));
        let own = self.properties.and_then(|node| node.child("a:prstGeom"));
        let mut shape = custom.or_else(|| geometry::preset(self.preset?, size, &geometry::adjustments(own)))?;
        if let Some(line) = line.filter(|line| line.head || line.tail) {
            self.put_arrows(&mut shape, line);
        }
        Some(shape)
    }

    fn put_arrows(&self, shape: &mut Object, line: &Line) {
        const MIN_HEAD: f64 = 8.0;
        const HEAD_FACTOR: f64 = 3.2;
        let Some(Value::Array(paths)) = shape.get_mut("paths") else { return };
        if paths.iter().any(is_filled) {
            return;
        }
        let size = (line.width.unwrap_or(1.0) * self.env.points_to_canvas() * HEAD_FACTOR).max(MIN_HEAD);
        let area = self.env.on_canvas(&self.frame);
        let head = |path: Option<&Value>, at_end: bool| geometry::arrow_head(path?.get("d")?.as_str()?, at_end, area, size);
        let heads = [line.head.then(|| head(paths.first(), false)), line.tail.then(|| head(paths.last(), true))];
        for d in heads.into_iter().flatten().flatten() {
            let mut path = Object::new();
            path.put("d", d);
            path.put("tone", "stroke");
            paths.push(path.into());
        }
        let mut arrows = Object::new();
        arrows.put_flag("head", line.head);
        arrows.put_flag("tail", line.tail);
        shape.put("arrows", arrows);
    }

    fn put_geometry(&self, element: &mut Object, shape: Option<Object>) {
        let custom = self.properties.is_some_and(|node| node.child("a:custGeom").is_some());
        let exact = self.preset.filter(|_| !custom).and_then(shape_names::shape_of);
        let kind = exact.unwrap_or(if shape.is_some() { "custom" } else { "rectangle" });
        element.put("shapeType", kind);
        let Some(mut shape) = shape else { return };
        if kind == "custom" {
            let paths = shape.get("paths").and_then(Value::as_array).into_iter().flatten();
            element.put("customPath", paths.filter_map(|path| path.get("d")?.as_str()).collect::<String>());
        }
        shape.put("shapeType", kind);
        element.put("geometry", shape);
    }
}

fn is_filled(path: &Value) -> bool {
    !matches!(path.get("tone").and_then(Value::as_str), Some("none" | "stroke"))
}

fn put_fill(element: &mut Object, fill: Option<&Fill>) {
    match fill {
        Some(Fill::Solid(color)) => {
            element.put("fillType", "solid");
            element.put("fill", color.css());
        }
        Some(Fill::Gradient(css)) => {
            element.put("fillType", "gradient");
            element.put("gradient", css.as_str());
        }
        _ => element.put("fillType", "none"),
    }
}

pub fn put_shadow(element: &mut Object, properties: Option<&Node>, env: &Env) {
    let Some(shadow) = properties.and_then(|node| node.path(&["a:effectLst", "a:outerShdw"])) else { return };
    let Some(color) = env.palette.color_in(Some(shadow)) else { return };
    let size = |name: &str| shadow.attr(name).and_then(js::parse_int).unwrap_or(0.0) / EMU_PER_POINT * env.points_to_canvas();
    let angle = (shadow.attr("dir").and_then(js::parse_int).unwrap_or(0.0) / 60_000.0).to_radians();
    element.put("shapeShadow", true);
    element.put("shadowColor", color.css());
    element.put_number("shadowBlur", js::tenth(size("blurRad")));
    element.put_number("shadowOffsetX", js::tenth(size("dist") * angle.cos()));
    element.put_number("shadowOffsetY", js::tenth(size("dist") * angle.sin()));
}
