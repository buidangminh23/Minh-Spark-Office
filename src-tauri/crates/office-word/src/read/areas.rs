use super::color::color;
use super::model::{emu, is_group, is_shape, text_of};
use super::picture::is_on;
use super::theme::Theme;
use crate::units::{number, EMU_PER_PX};
use crate::xml::{parse_number, Element};
use serde_json::{json, Value};

const DEGREE: f64 = 60_000.0;
const SIDE_INSET: f64 = 91_440.0;
const TOP_INSET: f64 = 45_720.0;
const ROUND_INSET: f64 = 0.146_446_609;
const CORNER: f64 = 0.166_67;

type Matrix = [f64; 6];

fn multiply(outer: Matrix, inner: Matrix) -> Matrix {
    [
        outer[0] * inner[0] + outer[2] * inner[1],
        outer[1] * inner[0] + outer[3] * inner[1],
        outer[0] * inner[2] + outer[2] * inner[3],
        outer[1] * inner[2] + outer[3] * inner[3],
        outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
        outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
    ]
}

#[derive(Clone, Copy)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Frame {
    fn of(transform: Option<&Element>) -> Self {
        let (at, size) = (transform.and_then(|own| own.child("off")), transform.and_then(|own| own.child("ext")));
        Self { x: emu(at, "x"), y: emu(at, "y"), width: emu(size, "cx"), height: emu(size, "cy") }
    }

    fn matrix(&self, transform: Option<&Element>) -> Matrix {
        let angle = (emu(transform, "rot") / DEGREE).to_radians();
        let mirror = |name: &str| if is_on(transform.and_then(|own| own.get(name))) { -1.0 } else { 1.0 };
        let (across, down, cos, sin) = (mirror("flipH"), mirror("flipV"), angle.cos(), angle.sin());
        let turned = [cos * across, sin * across, -sin * down, cos * down, self.x + self.width / 2.0, self.y + self.height / 2.0];
        multiply(turned, [1.0, 0.0, 0.0, 1.0, -self.width / 2.0, -self.height / 2.0])
    }
}

fn round(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn is_vertical(direction: Option<&str>) -> bool {
    matches!(direction, Some("vert" | "vert270" | "eaVert"))
}

fn text_insets(node: &Element, width: f64, height: f64) -> [f64; 4] {
    let geometry = node.child("spPr").and_then(|own| own.child("prstGeom"));
    match geometry.and_then(|own| own.get("prst")) {
        Some("ellipse" | "flowChartConnector") => [height * ROUND_INSET, width * ROUND_INSET, height * ROUND_INSET, width * ROUND_INSET],
        Some("diamond" | "flowChartDecision") => [height / 4.0, width / 4.0, height / 4.0, width / 4.0],
        Some("triangle") => [height / 2.0, width / 4.0, 0.0, width / 4.0],
        Some("roundRect" | "wedgeRoundRectCallout") => [width.min(height) * CORNER * ROUND_INSET * 2.0; 4],
        _ => [0.0; 4],
    }
}

fn paddings(body: Option<&Element>, upward: bool, inner: [f64; 4]) -> [f64; 4] {
    let side = |name: &str, standard: f64, own: f64| round(body.and_then(|body| body.get(name)).and_then(parse_number).unwrap_or(standard) / EMU_PER_PX + own);
    let [top, right, bottom, left] = [side("tIns", TOP_INSET, inner[0]), side("rIns", SIDE_INSET, inner[1]), side("bIns", TOP_INSET, inner[2]), side("lIns", SIDE_INSET, inner[3])];
    if upward { [bottom, left, top, right] } else { [top, right, bottom, left] }
}

fn area(node: &Element, matrix: Matrix, frame: Frame, theme: &Theme) -> Value {
    let body = node.child("bodyPr");
    let direction = body.and_then(|body| body.get("vert"));
    let (vertical, upward) = (is_vertical(direction), direction == Some("vert270"));
    let (width, height) = (frame.width * matrix[0].hypot(matrix[1]), frame.height * matrix[2].hypot(matrix[3]));
    let x = matrix[0] * frame.width / 2.0 + matrix[2] * frame.height / 2.0 + matrix[4];
    let y = matrix[1] * frame.width / 2.0 + matrix[3] * frame.height / 2.0 + matrix[5];
    let mirrored = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0.0;
    let angle = if mirrored { 0.0 } else { matrix[1].atan2(matrix[0]).to_degrees() } + if upward { 180.0 } else { 0.0 };
    let font = color(node.child("style").and_then(|style| style.child("fontRef")), theme).map_or_else(|| "#000000".to_owned(), |color| color.css());
    let mut out = json!({
        "left": number(round(x - width / 2.0)), "top": number(round(y - height / 2.0)), "width": number(round(width)), "height": number(round(height)),
        "angle": number(round(if angle > 180.0 { angle - 360.0 } else { angle })), "padding": paddings(body, upward, text_insets(node, width, height)).map(number), "anchor": body.and_then(|body| body.get("anchor")).unwrap_or("t"),
        "grows": body.is_some_and(|body| body.child("spAutoFit").is_some()) && !vertical, "color": font,
    });
    if vertical {
        out["vertical"] = true.into();
    }
    if direction == Some("eaVert") {
        out["upright"] = true.into();
    }
    out
}

struct Walk<'t> {
    theme: &'t Theme,
    found: Vec<Value>,
}

impl Walk<'_> {
    fn group(&mut self, node: &Element, matrix: Matrix, frame: Frame) {
        let transform = node.child("grpSpPr").and_then(|own| own.child("xfrm"));
        let (at, size) = (transform.and_then(|own| own.child("chOff")), transform.and_then(|own| own.child("chExt")));
        let (width, height) = (emu(size, "cx"), emu(size, "cy"));
        let scaled = if width != 0.0 && height != 0.0 {
            multiply([frame.width / width, 0.0, 0.0, frame.height / height, 0.0, 0.0], [1.0, 0.0, 0.0, 1.0, -emu(at, "x"), -emu(at, "y")])
        } else {
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
        };
        let inner = multiply(matrix, scaled);
        for child in node.elements() {
            let transform = child.child(if is_group(child) { "grpSpPr" } else { "spPr" }).and_then(|own| own.child("xfrm"));
            let frame = Frame::of(transform);
            let placed = multiply(inner, frame.matrix(transform));
            if is_group(child) {
                self.group(child, placed, frame);
            } else if is_shape(child) && text_of(child).is_some() {
                let member = self.found.len() + 1;
                let mut found = area(child, placed, frame, self.theme);
                found["member"] = member.into();
                self.found.push(found);
            }
        }
    }
}

pub fn areas(root: &Element, size: (f64, f64), theme: &Theme) -> Vec<Value> {
    let mut walk = Walk { theme, found: Vec::new() };
    let transform = root.child("grpSpPr").and_then(|own| own.child("xfrm"));
    let frame = Frame { x: 0.0, y: 0.0, width: size.0 * EMU_PER_PX, height: size.1 * EMU_PER_PX };
    let pixels = [1.0 / EMU_PER_PX, 0.0, 0.0, 1.0 / EMU_PER_PX, 0.0, 0.0];
    walk.group(root, multiply(pixels, frame.matrix(transform)), frame);
    walk.found
}
