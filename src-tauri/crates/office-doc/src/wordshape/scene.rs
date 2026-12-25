use super::colors::{color_in, fill_in, line_in, Dash, Fill, Line};
use super::matrix::{extent, offset, Matrix, Pair};
use super::model::{Area, Shape};
use crate::fields::Fields;
use crate::inline::Picture;
use crate::support::is_embedded;
use crate::vector::PREFIX;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use office_deck::color::Rgba;
use office_deck::geometry;
use office_deck::js::{to_number, Lookup, Object};
use office_deck::xml::Node;
use office_paint::Rect;
use serde_json::Value as Json;
use std::sync::Arc;

const EMU_PER_PX: f64 = 9525.0;
const PX_PER_POINT: f64 = 4.0 / 3.0;
const MAX_DEPTH: usize = 12;
const MAX_MARKUP: usize = 4 * 1024 * 1024;
const LEAST_HEAD: f64 = 6.0;
const HEAD_LINES: f64 = 3.2;
const LEAST_LINE: f64 = 0.5;
const SIDE_INSET: f64 = 91_440.0;
const TOP_INSET: f64 = 45_720.0;
const GROUPS: [&str; 4] = ["wgp", "grpSp", "wpc", "spTree"];
const SHAPES: [&str; 3] = ["wsp", "sp", "cxnSp"];
const TONES: [(&str, &str, f64); 4] = [("lighten", "#ffffff", 0.4), ("lightenLess", "#ffffff", 0.2), ("darken", "#000000", 0.4), ("darkenLess", "#000000", 0.2)];

pub struct Sketch {
    pub picture: Arc<Picture>,
    pub area: Rect,
}

#[derive(Default)]
pub struct Scene {
    pub art: Vec<Sketch>,
    pub areas: Vec<Area>,
}

#[derive(Default)]
struct Canvas {
    scene: Scene,
    markup: String,
    bounds: Option<[f64; 4]>,
    ids: usize,
}

fn part<'a>(node: &'a Node, name: &str) -> Option<&'a Node> {
    node.children.iter().find(|child| child.local() == name)
}

fn is_drawn(name: &str) -> bool {
    GROUPS.contains(&name) || SHAPES.contains(&name) || matches!(name, "pic" | "graphicFrame")
}

pub fn photo_source(fill: Option<&Node>) -> Option<&str> {
    fill?.child("a:blip")?.attr("r:embed")
}

fn picture(attrs: &[(&str, Json)]) -> Arc<Picture> {
    let mut fields = Fields::default();
    attrs.iter().for_each(|(key, value)| fields.set(key, value));
    Arc::new(Picture { attrs: fields })
}

fn paint(name: &str, color: Rgba) -> String {
    format!(" {name}=\"#{}\" {name}-opacity=\"{:.2}\"", color.hex(), color.alpha)
}

fn dashes(dash: Dash, width: f64) -> String {
    match dash {
        Dash::Solid => String::new(),
        Dash::Dashed => format!(" stroke-dasharray=\"{:.2} {:.2}\"", width * 4.0, width * 2.5),
        Dash::Dotted => format!(" stroke-dasharray=\"{:.2} {:.2}\"", width, width * 1.6),
    }
}

fn thickness(line: &Line) -> f64 {
    (line.width * PX_PER_POINT).max(LEAST_LINE)
}

fn heads(paths: &[Object], line: &Line, size: Pair) -> Vec<String> {
    let is_open = |path: &Object| Lookup::text(path, "tone") == Some("none");
    let (Some(first), Some(last)) = (paths.first(), paths.last()) else { return Vec::new() };
    if !paths.iter().all(is_open) {
        return Vec::new();
    }
    let long = (thickness(line) * HEAD_LINES).max(LEAST_HEAD);
    let head = |path: &Object, at_end: bool| geometry::arrow_head(Lookup::text(path, "d")?, at_end, size, long);
    [line.ends[0].then(|| head(first, false)), line.ends[1].then(|| head(last, true))].into_iter().flatten().flatten().collect()
}

impl Canvas {
    fn reach(&mut self, [x, y]: Pair, pad: f64) {
        let [left, top, right, bottom] = self.bounds.unwrap_or([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY]);
        self.bounds = Some([left.min(x - pad), top.min(y - pad), right.max(x + pad), bottom.max(y + pad)]);
    }

    fn outline(&mut self, path: &str, (matrix, size): (&Matrix, Pair), pad: f64) -> String {
        let mut drawn = String::new();
        let starts: Vec<usize> = path.match_indices(|letter: char| letter.is_ascii_uppercase()).map(|found| found.0).collect();
        for (index, start) in starts.iter().enumerate() {
            let segment = &path[*start..starts.get(index + 1).copied().unwrap_or(path.len())];
            drawn.push_str(&segment[..1]);
            for [x, y] in geometry::path_points(segment) {
                let point = matrix.project([x / 100.0 * size[0], y / 100.0 * size[1]]);
                self.reach(point, pad);
                drawn.push_str(&format!("{:.2} {:.2} ", point[0], point[1]));
            }
        }
        drawn
    }

    fn filling(&mut self, fill: &Fill) -> String {
        match fill {
            Fill::Solid(color) => paint("fill", *color),
            Fill::Stops { stops, angle } => {
                self.ids += 1;
                let id = self.ids;
                let stops: String = stops.iter().map(|(at, color)| format!("<stop offset=\"{at:.0}%\"{}/>", paint("stop-color", *color).replace("stop-color-opacity", "stop-opacity"))).collect();
                let markup = match angle {
                    None => format!("<radialGradient id=\"g{id}\">{stops}</radialGradient>"),
                    Some(angle) => {
                        let (dx, dy) = (angle.to_radians().sin() / 2.0, -angle.to_radians().cos() / 2.0);
                        format!("<linearGradient id=\"g{id}\" x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\">{stops}</linearGradient>", 0.5 - dx, 0.5 - dy, 0.5 + dx, 0.5 + dy)
                    }
                };
                self.markup.push_str(&format!("<defs>{markup}</defs>"));
                format!(" fill=\"url(#g{id})\"")
            }
            Fill::None | Fill::Picture(_) => " fill=\"none\"".to_owned(),
        }
    }

    fn flush(&mut self) {
        let markup = std::mem::take(&mut self.markup);
        let Some([left, top, right, bottom]) = self.bounds.take().filter(|_| !markup.is_empty()) else { return };
        let (left, top) = (left.floor(), top.floor());
        let (width, height) = ((right.ceil() - left).max(1.0), (bottom.ceil() - top).max(1.0));
        let svg = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"{left} {top} {width} {height}\">{markup}</svg>");
        let source = format!("{PREFIX};base64,{}", STANDARD.encode(svg));
        let area = Rect::new(left as f32, top as f32, width as f32, height as f32);
        self.scene.art.push(Sketch { picture: picture(&[("src", source.into())]), area });
    }

    fn photo(&mut self, source: &str, matrix: &Matrix, size: Pair) -> Option<()> {
        if !is_embedded(source) {
            return None;
        }
        self.flush();
        let (width, height) = (size[0] * matrix.across(), size[1] * matrix.down());
        let [x, y] = matrix.project([size[0] / 2.0, size[1] / 2.0]);
        let attrs = [("src", source.into()), ("rotate", matrix.degrees().into()), ("flipV", matrix.is_mirrored().into())];
        let area = Rect::new((x - width / 2.0) as f32, (y - height / 2.0) as f32, width as f32, height as f32);
        self.scene.art.push(Sketch { picture: picture(&attrs), area });
        Some(())
    }

    fn shape(&mut self, node: &Node, matrix: &Matrix, size: Pair) -> Option<()> {
        let properties = part(node, "spPr");
        let fill = fill_in(properties).unwrap_or(Fill::None);
        let line = line_in(properties);
        let preset = properties.and_then(|own| own.child("a:prstGeom"));
        let name = preset.and_then(|preset| preset.attr("prst")).unwrap_or("rect");
        let custom = properties.and_then(|own| own.child("a:custGeom")).and_then(|own| geometry::custom(own, size));
        let is_plain = custom.is_none() && name == "rect";
        let form = custom.or_else(|| geometry::preset(name, size, &geometry::adjustments(preset)))?;
        if let Fill::Picture(source) = &fill {
            is_plain.then_some(())?;
            self.photo(source, matrix, size)?;
        }
        self.paths(&form, (&fill, line.as_ref()), (matrix, size));
        if let Some(member) = node.attr("member").and_then(to_number).filter(|member| *member > 0.0) {
            part(node, "txXfrm").is_none().then_some(())?;
            let area = text_area(node, (matrix, size), Lookup::part(&form, "text"), member as usize);
            self.scene.areas.push(area);
        }
        (self.markup.len() <= MAX_MARKUP).then_some(())
    }

    fn paths(&mut self, form: &Object, (fill, line): (&Fill, Option<&Line>), (matrix, size): (&Matrix, Pair)) {
        let paths: Vec<Object> = Lookup::list(form, "paths").iter().filter_map(|path| path.as_object().cloned()).collect();
        let pad = line.map_or(0.0, thickness) / 2.0 + 0.5;
        let edge = line.map_or_else(String::new, |line| format!("{} stroke-width=\"{:.2}\" stroke-linejoin=\"round\"{}", paint("stroke", line.color), thickness(line), dashes(line.dash, thickness(line))));
        for path in &paths {
            let tone = Lookup::text(path, "tone").unwrap_or_default();
            let is_filled = tone != "none" && !matches!(fill, Fill::None | Fill::Picture(_));
            let edge = if path.get("outline") == Some(&Json::Bool(false)) { "" } else { &edge };
            if !is_filled && edge.is_empty() {
                continue;
            }
            let drawn = self.outline(Lookup::text(path, "d").unwrap_or_default(), (matrix, size), pad);
            let inside = if is_filled { self.filling(fill) } else { " fill=\"none\"".to_owned() };
            let overlay = TONES.iter().find(|entry| is_filled && entry.0 == tone);
            self.markup.push_str(&format!("<path d=\"{drawn}\"{inside} fill-rule=\"evenodd\"{}/>", if overlay.is_some() { "" } else { edge }));
            if let Some((_, color, share)) = overlay {
                self.markup.push_str(&format!("<path d=\"{drawn}\" fill=\"{color}\" fill-opacity=\"{share}\" fill-rule=\"evenodd\"{edge}/>"));
            }
        }
        let Some(line) = line else { return };
        let (across, down) = (matrix.across(), matrix.down());
        let room = [size[0].max(1.0 / across), size[1].max(1.0 / down)];
        for head in heads(&paths, line, [room[0] * across, room[1] * down]) {
            let drawn = self.outline(&head, (matrix, room), pad);
            self.markup.push_str(&format!("<path d=\"{drawn}\"{}/>", paint("fill", line.color)));
        }
    }

    fn group(&mut self, node: &Node, (matrix, size): (Matrix, Pair), depth: usize) -> Option<()> {
        (depth <= MAX_DEPTH).then_some(())?;
        let xfrm = part(node, "grpSpPr").and_then(|own| own.child("a:xfrm"));
        let ([x, y], [width, height]) = (offset(xfrm, "a:chOff"), extent(xfrm, "a:chExt"));
        let inner = if width != 0.0 && height != 0.0 { Matrix::scale([size[0] / width, size[1] / height]).then(Matrix::shift([-x, -y])) } else { Matrix::scale([1.0, 1.0]) };
        node.children.iter().filter(|member| is_drawn(&member.name)).try_for_each(|member| self.member(member, matrix.then(inner), depth + 1))
    }

    fn member(&mut self, node: &Node, parent: Matrix, depth: usize) -> Option<()> {
        let is_group = GROUPS.contains(&node.name.as_str());
        let xfrm = part(node, if is_group { "grpSpPr" } else { "spPr" }).and_then(|own| own.child("a:xfrm"));
        let size = extent(xfrm, "a:ext");
        let matrix = parent.then(Matrix::of_box(xfrm, offset(xfrm, "a:off"), size));
        match node.name.as_str() {
            "pic" => self.photo(photo_source(part(node, "blipFill"))?, &matrix, size),
            _ if is_group => self.group(node, (matrix, size), depth),
            name if SHAPES.contains(&name) => self.shape(node, &matrix, size),
            _ => None,
        }
    }
}

fn text_area(node: &Node, (matrix, size): (&Matrix, Pair), inset: Option<&Object>, member: usize) -> Area {
    let body = part(node, "bodyPr");
    let word = |name: &str| body.and_then(|body| body.attr(name)).unwrap_or_default();
    let (width, height) = (size[0] * matrix.across(), size[1] * matrix.down());
    let side = |name: &str, whole: f64, (key, usual): (&str, f64)| {
        let share = inset.and_then(|inset| Lookup::float(inset, name)).unwrap_or(0.0) / 100.0;
        (share * whole + body.and_then(|body| body.attr(key)).and_then(to_number).unwrap_or(usual) / EMU_PER_PX) as f32
    };
    let sides = [side("top", height, ("tIns", TOP_INSET)), side("right", width, ("rIns", SIDE_INSET)), side("bottom", height, ("bIns", TOP_INSET)), side("left", width, ("lIns", SIDE_INSET))];
    let [x, y] = matrix.project([size[0] / 2.0, size[1] / 2.0]);
    let is_upward = word("vert") == "vert270";
    let vertical = matches!(word("vert"), "vert" | "vert270" | "eaVert");
    let turned = if matrix.is_mirrored() { 0.0 } else { matrix.degrees() } + if is_upward { 180.0 } else { 0.0 };
    Area {
        member,
        place: [x - width / 2.0, y - height / 2.0, width, height].map(|value| value as f32),
        angle: turned as f32,
        padding: if is_upward { [sides[2], sides[3], sides[0], sides[1]] } else { sides },
        anchor: word("anchor").to_owned(),
        grows: body.is_some_and(|body| body.child("a:spAutoFit").is_some()) && !vertical,
        color: color_in(part(node, "style").and_then(|style| style.child("a:fontRef"))).map(|color| color.css()).unwrap_or_default(),
        vertical,
    }
}

impl Scene {
    pub fn of(shape: &Shape) -> Option<Self> {
        let size = [f64::from(shape.size.0) * EMU_PER_PX, f64::from(shape.size.1) * EMU_PER_PX];
        let xfrm = part(&shape.tree, if shape.is_single() { "spPr" } else { "grpSpPr" }).and_then(|own| own.child("a:xfrm"));
        let matrix = Matrix::scale([1.0 / EMU_PER_PX; 2]).then(Matrix::of_box(xfrm, [0.0; 2], size));
        let mut canvas = Canvas::default();
        if shape.is_single() {
            canvas.shape(&shape.tree, &matrix, size)?;
        } else {
            canvas.group(&shape.tree, (matrix, size), 0)?;
        }
        canvas.flush();
        Some(canvas.scene)
    }
}
