use crate::board::{polyline, Anchor, Board, Ink};
use crate::charts::BLUE;
use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use office_paint::tiny_skia::Stroke;
use office_paint::{Color, Rect};

const HALF: f32 = 50.0;
const DEPTH: f32 = 800.0;
const OPACITY: u8 = 217;
const NIGHT: Color = Color::rgb(15, 23, 42).with_alpha(217);

type Point = [f32; 3];

struct Face {
    corners: [Point; 4],
    light: f32,
    label: &'static str,
}

const FACES: [Face; 6] = [
    Face { corners: [[-1.0, -1.0, -1.0], [1.0, -1.0, -1.0], [1.0, 1.0, -1.0], [-1.0, 1.0, -1.0]], light: 0.7, label: "" },
    Face { corners: [[-1.0, 1.0, 1.0], [1.0, 1.0, 1.0], [1.0, 1.0, -1.0], [-1.0, 1.0, -1.0]], light: 0.5, label: "" },
    Face { corners: [[-1.0, -1.0, -1.0], [-1.0, -1.0, 1.0], [-1.0, 1.0, 1.0], [-1.0, 1.0, -1.0]], light: 0.85, label: "TRÁI" },
    Face { corners: [[1.0, -1.0, 1.0], [1.0, -1.0, -1.0], [1.0, 1.0, -1.0], [1.0, 1.0, 1.0]], light: 0.75, label: "PHẢI" },
    Face { corners: [[-1.0, -1.0, -1.0], [1.0, -1.0, -1.0], [1.0, -1.0, 1.0], [-1.0, -1.0, 1.0]], light: 1.15, label: "ĐỈNH" },
    Face { corners: [[-1.0, -1.0, 1.0], [1.0, -1.0, 1.0], [1.0, 1.0, 1.0], [-1.0, 1.0, 1.0]], light: 1.0, label: "TRƯỚC" },
];

fn lit(color: Color, light: f32) -> Color {
    let part = |value: u8| (f32::from(value) * light).min(255.0) as u8;
    Color::rgb(part(color.red), part(color.green), part(color.blue)).with_alpha(OPACITY)
}

fn turned([x, y, z]: Point, (tilt, spin): (f32, f32)) -> Point {
    let (x, z) = (x * spin.cos() + z * spin.sin(), z * spin.cos() - x * spin.sin());
    [x * HALF, (y * tilt.cos() - z * tilt.sin()) * HALF, (y * tilt.sin() + z * tilt.cos()) * HALF]
}

pub fn paint_model(element: &Element, board: &mut Board, size: (f32, f32)) {
    let data: Fields = element.fields.get("model3d").unwrap_or_default();
    let angle = |key: &str, fallback: f64| (data.number(key).unwrap_or(fallback) as f32).to_radians();
    let turn = (angle("rotX", 25.0), angle("rotY", -35.0));
    let ink = data.text("color").and_then(|text| color(&text)).unwrap_or(BLUE);
    let middle = (size.0 / 2.0, size.1 / 2.0);
    let mut faces: Vec<_> = FACES.iter().map(|face| (face, face.corners.map(|corner| turned(corner, turn)))).collect();
    let deep = |corners: &[Point; 4]| corners.iter().map(|corner| corner[2]).sum::<f32>();
    faces.sort_by(|one, two| deep(&one.1).total_cmp(&deep(&two.1)));
    for (face, corners) in faces {
        let seen = corners.map(|[x, y, z]| (middle.0 + x * DEPTH / (DEPTH - z), middle.1 + y * DEPTH / (DEPTH - z)));
        let Some(path) = polyline(&[seen[0], seen[1], seen[2], seen[3], seen[0]]) else { continue };
        board.fill(&path, lit(ink, face.light));
        board.stroke(&path, &Stroke::default(), Color::WHITE.with_alpha(102));
        if deep(&corners) > HALF * 2.0 {
            let centre = seen.iter().fold((0.0, 0.0), |sum, point| (sum.0 + point.0 / 4.0, sum.1 + point.1 / 4.0));
            board.label(face.label, Ink::new(12.0, Color::WHITE).bold(), Anchor::Middle, (centre.0, centre.1 + 4.0));
        }
    }
    let kind = data.text("type").unwrap_or_else(|| "cube".to_owned()).to_uppercase();
    let (text, ink) = (format!("Mô hình 3D ({kind})"), Ink::new(10.0, Color::WHITE));
    let width = board.width_of(&text, ink) + 16.0;
    board.round(Rect::new(middle.0 - width / 2.0, size.1 - 24.0, width, 18.0), 9.0, NIGHT);
    board.label(&text, ink, Anchor::Middle, (middle.0, size.1 - 11.5));
}
