use crate::art::{Art, Part};
use crate::atom::Atom;
use crate::flow::Flow;
use crate::look::RunLook;
use crate::prepare::Prepared;
use crate::turned::ENDLESS;
use office_paint::{Color, Rect, TextStyle};

const KATEX_SCALE: f32 = 1.21;
const SIDE: f32 = 2.0;
const LEAST_MARGIN: f32 = 12.0;
const BOX_PAD: (f32, f32) = (7.0, 3.0);
const BOX_RADIUS: f32 = 2.0;
const NUMBER_SIZE: f32 = 16.0;
const NUMBER_ROOM: f32 = 3.5;
const LINE_SLACK: f32 = 0.5;
const SIZES: std::ops::RangeInclusive<f64> = 50.0..=300.0;
const EMPTY: &str = "\\square";

pub struct Equation {
    pub latex: String,
    pub display: bool,
    pub numbered: bool,
    pub align: String,
    pub size: f64,
    pub color: Option<Color>,
    pub boxed: bool,
}

impl Atom {
    pub fn equation(&self) -> Equation {
        let flag = |key: &str| self.attrs.json(key).is_some_and(|value| value.as_bool().unwrap_or(false));
        let align = self.word("align");
        Equation {
            latex: self.word("latex"),
            display: flag("display"),
            numbered: flag("display") && flag("numbered"),
            align: if matches!(align.as_str(), "left" | "right") { align } else { "center".to_owned() },
            size: self.attrs.number("size").filter(|size| SIZES.contains(size)).unwrap_or(100.0),
            color: Color::parse(&self.word("color")),
            boxed: flag("boxed"),
        }
    }
}

impl Flow<'_> {
    fn number_of_equation(&mut self, label: &str, (width, color): (f32, Color), art: &mut Art) {
        let block = self.line_of(label, &TextStyle { size: NUMBER_SIZE, color, bold: false, italic: false, ..self.tools.sheet.text.clone() }, 1.0);
        let (x, y) = (width - block.width(), (art.below - art.above - block.height()) / 2.0);
        art.parts.push(Part::Text { block: Box::new(block), x, y });
    }

    fn equation_art(&mut self, equation: &Equation, look: &RunLook, (label, room): (&str, f32)) -> Option<Art> {
        let size = look.text.size * equation.size as f32 / 100.0;
        let color = equation.color.unwrap_or(look.text.color);
        let latex = if equation.latex.trim().is_empty() { EMPTY } else { &equation.latex };
        let block = self.tools.fonts.math(latex, (size * KATEX_SCALE, color), self.tools.scale)?;
        let pad = if equation.boxed { BOX_PAD } else { (0.0, 0.0) };
        let (across, above, height) = (block.width() + 2.0 * pad.0, block.ascent() + pad.1, block.height() + 2.0 * pad.1);
        let side = if equation.numbered { NUMBER_ROOM * size } else { 0.0 };
        let natural = across + 2.0 * side.max(SIDE);
        let width = if equation.display && room < ENDLESS / 2.0 { (room - LINE_SLACK).max(natural) } else { natural };
        let left = match equation.align.as_str() {
            _ if !equation.display => SIDE,
            "left" => side,
            "right" => width - side - across,
            _ => (width - across) / 2.0,
        };
        let mut art = Art { width, above, below: height - above, parts: Vec::new() };
        if equation.boxed {
            art.parts.push(Part::Frame { area: Rect::new(left, -above, across, height), color, radius: BOX_RADIUS, width: 1.0 });
        }
        art.parts.push(Part::Math { block, x: left + pad.0, y: pad.1 - above });
        if equation.numbered {
            self.number_of_equation(label, (width, color), &mut art);
        }
        if equation.display {
            let margin = size.max(LEAST_MARGIN);
            (art.above, art.below) = (art.above + margin, art.below + margin);
        }
        Some(art)
    }

    pub fn equation(&mut self, ready: &mut Prepared, atom: &Atom, look: &RunLook, (label, room): (&str, f32)) -> bool {
        let art = self.equation_art(&atom.equation(), look, (label, room));
        art.map(|art| ready.hole(art, look)).is_some()
    }
}
