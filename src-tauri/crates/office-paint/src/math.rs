use crate::math_parse::{parse, Class, Face, Mark, Node};
use crate::{Color, Fonts, Rect, Surface, TextBlock, TextOptions, TextStyle};
use tiny_skia::{LineCap, LineJoin, Path, PathBuilder, Stroke, Transform};

const FAMILY: &str = "Cambria Math, STIX Two Math, Latin Modern Math, Cambria, Times New Roman";
const SLANTED: &str = "Cambria, STIX Two Text, Times New Roman";
const SMALLER: f32 = 0.7;
const SMALLEST: f32 = 6.0;
const ASCENT: f32 = 0.72;
const DESCENT: f32 = 0.22;
const AXIS: f32 = 0.26;
const RULE: f32 = 0.055;
const GAP: f32 = 0.16;
const LARGE: f32 = 1.45;
const RAISE: f32 = 0.42;
const DROP: f32 = 0.2;
const COLUMN_GAP: f32 = 0.9;
const ROW_GAP: f32 = 0.35;

enum Piece {
    Text(TextBlock),
    Rule(f32, f32),
    Curve(Path, f32),
}

#[derive(Default)]
struct Part {
    width: f32,
    ascent: f32,
    descent: f32,
    pieces: Vec<(f32, f32, Piece)>,
}

pub struct MathBlock {
    part: Part,
    color: Color,
}

struct Layouter<'f> {
    fonts: &'f mut Fonts,
    color: Color,
    scale: f32,
}

impl Part {
    fn put(&mut self, x: f32, y: f32, other: Self) {
        self.width = self.width.max(x + other.width);
        self.ascent = self.ascent.max(other.ascent - y);
        self.descent = self.descent.max(other.descent + y);
        self.pieces.extend(other.pieces.into_iter().map(|(across, down, piece)| (x + across, y + down, piece)));
    }

    fn after(&mut self, gap: f32, other: Self) {
        let x = self.width + gap;
        self.put(x, 0.0, other);
    }

    fn height(&self) -> f32 {
        self.ascent + self.descent
    }

    fn blank(width: f32) -> Self {
        Self { width, ..Self::default() }
    }
}

fn space_between(left: Option<Class>, right: Class) -> f32 {
    match (left, right) {
        (None, _) | (Some(Class::Open), _) | (_, Class::Close | Class::Comma) => 0.0,
        (Some(Class::Relation), Class::Relation) => 0.0,
        (Some(Class::Relation), _) | (_, Class::Relation) => 0.278,
        (Some(Class::Operator), Class::Operator) => 0.0,
        (Some(Class::Operator), _) | (_, Class::Operator) => 0.222,
        (Some(Class::Comma), _) => 0.167,
        (Some(Class::Word), Class::Open) => 0.0,
        (Some(Class::Word), _) | (_, Class::Word) => 0.167,
        _ => 0.0,
    }
}

fn class_of(node: &Node) -> Class {
    match node {
        Node::Symbol { class, .. } => *class,
        Node::Large { .. } => Class::Word,
        Node::Script { base, .. } | Node::Stack { base, .. } => class_of(base),
        _ => Class::Plain,
    }
}

fn fence(sign: &str, height: f32, size: f32) -> Option<(Path, f32)> {
    let width = size * 0.32;
    let (near, far, middle) = (width * 0.2, width * 0.85, height / 2.0);
    let mut path = PathBuilder::new();
    let (start, end) = if matches!(sign, ")" | "]" | "}" | "⌋" | "⌉" | "⟩") { (near, far) } else { (far, near) };
    match sign {
        "(" | ")" => {
            path.move_to(start, 0.0);
            path.quad_to(end * 2.0 - start * 0.6 - end * 0.4, middle, start, height);
        }
        "[" | "]" | "⌊" | "⌋" | "⌈" | "⌉" => {
            path.move_to(if "⌊⌋".contains(sign) { end } else { start }, 0.0);
            path.line_to(end, 0.0);
            path.line_to(end, height);
            path.line_to(if "⌈⌉".contains(sign) { end } else { start }, height);
        }
        "{" | "}" => {
            let (spine, curve) = ((start + end) / 2.0, (height * 0.2).min(width));
            path.move_to(start, 0.0);
            path.quad_to(spine, 0.0, spine, curve);
            path.line_to(spine, middle - curve);
            path.quad_to(spine, middle, end, middle);
            path.quad_to(spine, middle, spine, middle + curve);
            path.line_to(spine, height - curve);
            path.quad_to(spine, height, start, height);
        }
        "⟨" | "⟩" | "<" | ">" => {
            path.move_to(start, 0.0);
            path.line_to(end, middle);
            path.line_to(start, height);
        }
        "‖" => {
            for x in [near, far * 0.8] {
                path.move_to(x, 0.0);
                path.line_to(x, height);
            }
        }
        "|" | "/" | "∣" => {
            path.move_to(if sign == "/" { far } else { width / 2.0 }, 0.0);
            path.line_to(if sign == "/" { near } else { width / 2.0 }, height);
        }
        _ => return None,
    }
    path.finish().map(|path| (path, width))
}

impl Layouter<'_> {
    fn text(&mut self, text: &str, face: Face, size: f32) -> Part {
        let is_slanted = face == Face::Italic;
        let family = if is_slanted || face == Face::Bold { SLANTED } else { FAMILY };
        let style = TextStyle { family: family.to_owned(), size, bold: face == Face::Bold, italic: is_slanted, color: self.color, ..TextStyle::default() };
        let block = self.fonts.layout(text, &style, &[], TextOptions::default(), self.scale);
        let baseline = block.layout().get(0).map_or(0.0, |line| line.metrics().baseline) / block.scale();
        let trailing = text.chars().rev().take_while(|letter| *letter == ' ').count() as f32 * size * 0.25;
        Part { width: block.width() + trailing, ascent: size * ASCENT, descent: size * DESCENT, pieces: vec![(0.0, -baseline, Piece::Text(block))] }
    }

    fn row(&mut self, nodes: &[Node], size: f32) -> Part {
        let mut row = Part::default();
        let mut last = None;
        for node in nodes {
            if let Node::Space(width) = node {
                row.width = (row.width + width * size).max(0.0);
                continue;
            }
            let mut class = class_of(node);
            if class == Class::Operator && matches!(last, None | Some(Class::Operator | Class::Relation | Class::Open | Class::Comma)) {
                class = Class::Plain;
            }
            let part = self.node(node, size);
            row.after(space_between(last, class) * size, part);
            last = Some(class);
        }
        if row.pieces.is_empty() {
            (row.ascent, row.descent) = (size * ASCENT, size * DESCENT);
        }
        row
    }

    fn node(&mut self, node: &Node, size: f32) -> Part {
        let small = (size * SMALLER).max(SMALLEST.min(size));
        match node {
            Node::Row(nodes) => self.row(nodes, size),
            Node::Space(width) => Part::blank(width * size),
            Node::Symbol { text, class, face } => {
                let is_upright = *face == Face::Italic && !matches!(class, Class::Letter | Class::Word) || matches!(face, Face::Double | Face::Script);
                self.text(text, if is_upright { Face::Upright } else { *face }, size)
            }
            Node::Large { text, is_word, .. } => self.large(text, *is_word, size),
            Node::Fraction { top, bottom, has_rule } => {
                let parts = (self.node(top, size * 0.9), self.node(bottom, size * 0.9));
                fraction(parts, *has_rule, size)
            }
            Node::Root { body, index } => {
                let index = index.as_ref().map(|index| self.node(index, small * SMALLER));
                root(self.node(body, size), index, size)
            }
            Node::Script { base, below, above } => {
                let parts = (self.node(base, size), below.as_ref().map(|below| self.node(below, small)), above.as_ref().map(|above| self.node(above, small)));
                if matches!(**base, Node::Large { has_limits: true, .. } | Node::Marked { mark: Mark::BraceAbove | Mark::BraceBelow, .. }) { limits(parts, size) } else { scripts(parts, size, matches!(**base, Node::Large { .. })) }
            }
            Node::Accent { body, sign } => {
                let (body, sign) = (self.node(body, size), self.text(sign, Face::Upright, size * if *sign == "→" { SMALLER } else { 1.0 }));
                accent(body, sign, size)
            }
            Node::Line { body, is_above } => line(self.node(body, size), *is_above, size),
            Node::Fence { left, right, body } => fenced(self.node(body, size), (left, right), size),
            Node::Stack { base, below, above } => {
                let parts = (self.node(base, size), below.as_ref().map(|below| self.node(below, small)), above.as_ref().map(|above| self.node(above, small)));
                limits(parts, size)
            }
            Node::Marked { body, mark } => marked(self.node(body, size), *mark, size),
            Node::Grid { rows, is_left, bars } => {
                let rows = rows.iter().map(|row| row.iter().map(|cell| self.node(cell, size)).collect()).collect();
                grid(rows, *is_left, bars, size)
            }
        }
    }

    fn large(&mut self, text: &str, is_word: bool, size: f32) -> Part {
        if is_word {
            return self.text(text, Face::Upright, size);
        }
        let grown = size * LARGE;
        let mut part = Part::default();
        part.put(0.0, grown * AXIS - size * AXIS, self.text(text, Face::Upright, grown));
        part
    }
}

fn fraction((top, bottom): (Part, Part), has_rule: bool, size: f32) -> Part {
    let (axis, gap) = (-size * AXIS, size * GAP);
    let width = top.width.max(bottom.width) + size * 0.2;
    let mut part = Part::blank(width);
    let (left, right) = ((width - top.width) / 2.0, (width - bottom.width) / 2.0);
    part.put(left, axis - gap - top.descent, top);
    part.put(right, axis + gap + bottom.ascent, bottom);
    if has_rule {
        part.pieces.push((0.0, axis - size * RULE / 2.0, Piece::Rule(width, size * RULE)));
    }
    part
}

fn root(body: Part, index: Option<Part>, size: f32) -> Part {
    let (gap, sign) = (size * GAP * 0.8, size * 0.55);
    let (top, bottom) = (-body.ascent - gap, body.descent);
    let shift = index.as_ref().map_or(0.0, |index| (index.width - sign * 0.55).max(0.0));
    let mut path = PathBuilder::new();
    path.move_to(0.0, bottom - body.height() * 0.42);
    path.line_to(sign * 0.25, bottom - body.height() * 0.5);
    path.line_to(sign * 0.55, bottom);
    path.line_to(sign, top);
    path.line_to(sign + body.width + gap, top);
    let mut part = Part::blank(shift + sign + body.width + gap);
    (part.ascent, part.descent) = (-top + size * RULE, body.descent);
    if let Some(path) = path.finish() {
        part.pieces.push((shift, 0.0, Piece::Curve(path, size * RULE)));
    }
    if let Some(index) = index {
        part.put(0.0, bottom - body.height() * 0.55 - index.descent, index);
    }
    part.put(shift + sign, 0.0, body);
    part
}

fn limits((base, below, above): (Part, Option<Part>, Option<Part>), size: f32) -> Part {
    let width = [Some(&base), below.as_ref(), above.as_ref()].into_iter().flatten().map(|part| part.width).fold(0.0, f32::max);
    let (top, bottom, gap) = (-base.ascent, base.descent, size * GAP * 0.5);
    let mut part = Part::blank(width);
    part.put((width - base.width) / 2.0, 0.0, base);
    if let Some(above) = above {
        part.put((width - above.width) / 2.0, top - gap - above.descent, above);
    }
    if let Some(below) = below {
        part.put((width - below.width) / 2.0, bottom + gap + below.ascent, below);
    }
    part
}

fn scripts((base, below, above): (Part, Option<Part>, Option<Part>), size: f32, is_large: bool) -> Part {
    let raise = (size * RAISE).max(base.ascent - size * 0.35);
    let drop = (size * DROP).max(base.descent - size * 0.05);
    let (x, back) = (base.width, if is_large { size * 0.25 } else { 0.0 });
    let mut part = base;
    if let Some(above) = above {
        part.put(x, -raise, above);
    }
    if let Some(below) = below {
        part.put((x - back).max(0.0), drop, below);
    }
    part.width += size * 0.04;
    part
}

fn accent(body: Part, sign: Part, size: f32) -> Part {
    let (x, y) = ((body.width - sign.width) / 2.0 + size * 0.05, size * ASCENT - body.ascent - if sign.ascent < size * ASCENT { size * 0.62 } else { -size * 0.12 });
    let (width, ascent) = (body.width, body.ascent + size * 0.24);
    let mut part = body;
    part.put(x, y, sign);
    (part.width, part.ascent) = (width, ascent);
    part
}

fn line(body: Part, is_above: bool, size: f32) -> Part {
    let y = if is_above { -body.ascent - size * 0.08 } else { body.descent + size * 0.04 };
    let mut part = body;
    part.pieces.push((0.0, y, Piece::Rule(part.width, size * RULE)));
    if is_above { part.ascent += size * GAP } else { part.descent += size * GAP }
    part
}

fn fenced(body: Part, (left, right): (&str, &str), size: f32) -> Part {
    let axis = size * AXIS;
    let half = (body.ascent - axis).max(body.descent + axis).max(size * 0.5);
    let mut part = Part::default();
    let side = |part: &mut Part, sign: &str| {
        if let Some((path, width)) = fence(sign, half * 2.0, size) {
            let sign = Part { width, ascent: half + axis, descent: half - axis, pieces: vec![(0.0, -axis - half, Piece::Curve(path, size * RULE))] };
            part.after(size * 0.03, sign);
        }
    };
    side(&mut part, left);
    part.after(size * 0.05, body);
    side(&mut part, right);
    part
}

fn marked(body: Part, mark: Mark, size: f32) -> Part {
    let (pad, wide) = (if mark == Mark::Frame { size * 0.3 } else { 0.0 }, body.width);
    let (top, bottom) = (-body.ascent - pad, body.descent + pad);
    let right = wide + 2.0 * pad;
    let mut path = PathBuilder::new();
    let mut lines = |points: &[(f32, f32)]| points.iter().enumerate().for_each(|(index, point)| if index == 0 { path.move_to(point.0, point.1) } else { path.line_to(point.0, point.1) });
    let (tip, up, low) = (size * 0.12, top - size * 0.14, bottom + size * 0.1);
    match mark {
        Mark::Frame => lines(&[(0.0, top), (right, top), (right, bottom), (0.0, bottom), (0.0, top)]),
        Mark::Rising => lines(&[(0.0, bottom), (right, top)]),
        Mark::Falling => lines(&[(0.0, top), (right, bottom)]),
        Mark::Cross => {
            lines(&[(0.0, bottom), (right, top)]);
            lines(&[(0.0, top), (right, bottom)]);
        }
        Mark::Arrow => {
            lines(&[(0.0, up), (right, up)]);
            lines(&[(right - tip, up - tip), (right, up), (right - tip, up + tip)]);
        }
        Mark::BraceAbove => lines(&[(0.0, up + tip), (tip, up), (right / 2.0 - tip, up), (right / 2.0, up - tip), (right / 2.0 + tip, up), (right - tip, up), (right, up + tip)]),
        Mark::BraceBelow => lines(&[(0.0, low - tip), (tip, low), (right / 2.0 - tip, low), (right / 2.0, low + tip), (right / 2.0 + tip, low), (right - tip, low), (right, low - tip)]),
    }
    let mut part = Part::blank(right);
    part.put(pad, 0.0, body);
    part.width = right;
    part.ascent = if matches!(mark, Mark::Arrow | Mark::BraceAbove) { tip - up } else { -top };
    part.descent = if mark == Mark::BraceBelow { low + tip } else { bottom };
    if let Some(path) = path.finish() {
        part.pieces.push((0.0, 0.0, Piece::Curve(path, size * RULE)));
    }
    part
}

fn grid(rows: Vec<Vec<Part>>, is_left: bool, bars: &[usize], size: f32) -> Part {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<f32> = (0..columns).map(|column| rows.iter().filter_map(|row| row.get(column)).map(|cell| cell.width).fold(0.0, f32::max)).collect();
    let gap = if is_left { size * 0.3 } else { size * COLUMN_GAP };
    let row_gap = size * ROW_GAP;
    let tall = |row: &[Part]| row.iter().fold((size * ASCENT, size * DESCENT), |(up, down), cell| (up.max(cell.ascent), down.max(cell.descent)));
    let heights: Vec<(f32, f32)> = rows.iter().map(|row| tall(row)).collect();
    let total = heights.iter().map(|(up, down)| up + down).sum::<f32>() + row_gap * heights.len().saturating_sub(1) as f32;
    let mut part = Part::default();
    let mut y = -total / 2.0 - size * AXIS;
    for (row, (up, down)) in rows.into_iter().zip(heights) {
        let mut x = 0.0;
        for (cell, width) in row.into_iter().zip(&widths) {
            let shift = if is_left { 0.0 } else { (width - cell.width) / 2.0 };
            part.put(x + shift, y + up, cell);
            x += width + gap;
        }
        y += up + down + row_gap;
    }
    for bar in bars {
        let x = widths.iter().take(*bar).map(|width| width + gap).sum::<f32>() - gap / 2.0;
        part.pieces.push((x.clamp(0.0, part.width), -total / 2.0 - size * AXIS, Piece::Rule(size * RULE, total)));
    }
    part
}

impl MathBlock {
    pub fn width(&self) -> f32 {
        self.part.width
    }

    pub fn height(&self) -> f32 {
        self.part.height()
    }

    pub fn ascent(&self) -> f32 {
        self.part.ascent
    }
}

impl Fonts {
    pub fn math(&mut self, latex: &str, (size, color): (f32, Color), scale: f32) -> Option<MathBlock> {
        let node = parse(latex)?;
        let part = Layouter { fonts: self, color, scale }.node(&node, size);
        Some(MathBlock { part, color })
    }

    pub fn draw_math(&mut self, surface: &mut Surface, block: &MathBlock, (left, top): (f32, f32)) {
        let baseline = top + block.part.ascent;
        for (x, y, piece) in &block.part.pieces {
            let (x, y) = (left + x, baseline + y);
            match piece {
                Piece::Text(text) => self.draw(surface, text, x, y),
                Piece::Rule(width, height) => surface.fill(Rect::new(x, y, *width, *height), block.color),
                Piece::Curve(path, width) => {
                    let stroke = Stroke { width: *width, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Stroke::default() };
                    surface.stroke_path(path, Transform::from_translate(x, y), &stroke, block.color);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEB_SAMPLES: [&str; 6] = [
        r"f(x) = \int_{-\infty}^\infty \hat{f}(\xi) e^{2\pi i \xi x} d\xi",
        r"E = mc^2 \quad \text{và} \quad \oint_{\partial \Omega} \mathbf{B} \cdot d\mathbf{l} = \mu_0 I_{\text{enc}}",
        r"x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}",
        r"\sum_{i=1}^{n} i = \frac{n(n+1)}{2}, \lim_{x \to 0} \frac{\sin x}{x} = 1",
        r"\left( \begin{bmatrix} a & b \\ c & d \end{bmatrix} \right)^{-1} \in \mathbb{R}",
        r"|x| = \begin{cases} x & x \ge 0 \\ -x & x < 0 \end{cases}, f''(x), \sqrt[3]{\overline{z}}",
    ];

    #[test]
    fn equations_are_laid_out_and_drawn() {
        let mut fonts = Fonts::new();
        for latex in WEB_SAMPLES {
            let block = fonts.math(latex, (20.0, Color::BLACK), 1.0).unwrap_or_else(|| panic!("{latex}"));
            assert!(block.width() > 60.0 && block.height() >= 18.0, "{latex}: {} x {}", block.width(), block.height());
            let mut pixels = vec![0_u8; 600 * 120 * 4];
            fonts.draw_math(&mut Surface::new(&mut pixels, 600, 120, 1.0), &block, (10.0, 10.0));
            assert!(pixels.iter().any(|byte| *byte != 0));
        }
    }

    #[test]
    fn the_formulas_of_the_web_gallery_are_all_drawn() {
        let mut fonts = Fonts::new();
        for latex in [
            r"\left[\begin{array}{l}x=\alpha+k2\pi\\x=\pi-\alpha+k2\pi\end{array}\right.\;(k\in\mathbb{Z})",
            r"\left(\begin{array}{cc|c}1 & 2 & 3\\4 & 5 & 6\end{array}\right)",
            r"\overset{\text{def}}{=} \underset{a}{b} \xrightarrow{t} \xleftarrow[p]{t} \overset{\frown}{AB}",
            r"\boxed{x} \cancel{x} \bcancel{x} \xcancel{x} \overrightarrow{AB} \overbrace{a+b}^{n} \underbrace{a+b}_{n}",
            r"a\equiv b\pmod{n}, A\not\subset B, \oiint_{S} f, x\leqslant y \therefore \square",
            r"K_c=\frac{[\ce{NH3}]^{2}}{[\ce{N2}][\ce{H2}]^{3}}, \ce{CaCO3 ->[t^\circ] CaO + CO2 ^}",
            r"n=\frac{m}{M}=\frac{V}{22{,}4}, {}^{a}\!/_{b}, \left.uv\right|_{a}^{b}, f'(x_0)",
        ] {
            assert!(fonts.math(latex, (20.0, Color::BLACK), 1.0).is_some(), "{latex}");
        }
    }

    #[test]
    fn a_fraction_is_taller_than_its_parts_and_scripts_are_narrower() {
        let mut fonts = Fonts::new();
        let mut size = |latex: &str| {
            let block = fonts.math(latex, (20.0, Color::BLACK), 1.0).unwrap();
            (block.width(), block.height())
        };
        assert!(size(r"\frac{a}{b}").1 > size("a").1 * 1.6);
        assert!(size("x^{22}").0 < size("x 22").0);
        assert!(size(r"\sum_{i=1}^{n}").1 > size(r"\sum").1);
    }

    #[test]
    fn broken_or_endless_formulas_are_refused() {
        let mut fonts = Fonts::new();
        let deep = "{".repeat(200) + &"}".repeat(200);
        for latex in [r"\unknown{x}", r"\frac{a}", "x^2^3", "{x", "x}", deep.as_str(), &"x".repeat(5_000), r"\begin{matrix} a \end{pmatrix}", r"\left( x", r"\sqrt[3", r"\"] {
            assert!(fonts.math(latex, (20.0, Color::BLACK), 1.0).is_none(), "{latex}");
        }
    }
}
