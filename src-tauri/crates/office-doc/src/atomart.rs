use crate::art::{Art, Part};
use crate::atom::{Atom, AtomKind};
use crate::effects::LineStyle;
use crate::flow::Flow;
use crate::inline::OBJECT;
use crate::ledger::MergeLook;
use crate::look::{RunLook, Script, SCRIPT_SCALE};
use crate::prepare::Prepared;
use office_paint::{Color, Rect, TextBlock, TextOptions, TextStyle};

pub const ATOM_LEN: usize = OBJECT.len_utf8();
const LONGEST_LABEL: usize = 400;
const ACCENT: Color = Color::rgb(0x2b, 0x57, 0x9a);
const REFERENCE: Color = Color::rgb(0x1a, 0x5f, 0xb4);
const FIELD_FILL: Color = Color::rgb(148, 163, 184).with_alpha(46);
const MERGE_FILL: Color = Color::rgb(0xee, 0xf2, 0xff);
const MERGE_INK: Color = Color::rgb(0x43, 0x38, 0xca);
const STEP_FILL: Color = Color::rgb(0xf1, 0xf5, 0xf9);
const STEP_INK: Color = Color::rgb(0x47, 0x55, 0x69);
const VALUE_FILL: Color = Color::rgb(0xfe, 0xf9, 0xc3);
const VALUE_INK: Color = Color::rgb(0x1f, 0x24, 0x30);
const LIT_FILL: Color = Color::rgb(0xfd, 0xe0, 0x47);
const MERGE_SCALE: f32 = 0.95;
const FLAG: Color = Color::rgb(0xd9, 0x8e, 0x04);
const FLAG_SIZE: (f32, f32) = (8.0, 12.0);
const FLAG_NOTCH: f32 = 0.72;
const PILL_SCALE: f32 = 0.9;
const PILL_LINE: f32 = 1.5;
const PILL_PAD: f32 = 8.0;
const CHIP_RADIUS: f32 = 10.0;
const FILE_RADIUS: f32 = 12.0;
const FILE_EDGE: Color = Color::rgb(0xcb, 0xd5, 0xe1);
const FILE_FILL: Color = Color::rgb(0xf8, 0xfa, 0xfc);
const FILE_INK: Color = Color::rgb(0x1e, 0x3a, 0x8a);
const SIGN_SCALE: f32 = 0.92;
const SIGN_LEAST: f32 = 120.0;
const SIGN_PAD: (f32, f32) = (8.0, 4.0);
const SIGN_LINE: f32 = 2.0;
const SIGN_FILL: Color = Color::rgb(0xfe, 0xf9, 0xc3);
const SIGN_INK: Color = Color::rgb(0x85, 0x4d, 0x0e);
const SIGN_PICTURE: (f32, f32) = (220.0, 70.0);

struct Pill {
    fill: Color,
    ink: Color,
    edge: Option<Color>,
    radius: f32,
}

fn chip_look(kind: &str) -> Pill {
    let (fill, ink) = match kind {
        "status" => (Color::rgb(0xec, 0xfd, 0xf5), Color::rgb(0x16, 0x65, 0x34)),
        "person" => (Color::rgb(0xfe, 0xf3, 0xc7), Color::rgb(0x92, 0x40, 0x0e)),
        _ => (Color::rgb(0xee, 0xf2, 0xff), Color::rgb(0x37, 0x30, 0xa3)),
    };
    Pill { fill, ink, edge: None, radius: CHIP_RADIUS }
}

pub fn baseline(block: &TextBlock) -> f32 {
    block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / block.scale())
}

fn flag() -> Art {
    let (width, height) = FLAG_SIZE;
    let top = 1.0 - height;
    let points = vec![(1.0, top), (1.0 + width, top), (1.0 + width, 1.0), (1.0 + width / 2.0, top + height * FLAG_NOTCH), (1.0, 1.0)];
    Art { width: width + 2.0, above: -top, below: 1.0, parts: vec![Part::Polygon { points, color: FLAG }] }
}

impl Prepared {
    pub fn hole(&mut self, art: Art, look: &RunLook) {
        self.words(OBJECT.encode_utf8(&mut [0; 4]), &RunLook::plain(&TextStyle { color: crate::prepare::HIDDEN, underline: false, strike: false, ..look.text.clone() }));
        let end = self.text.len();
        self.holes.push(office_paint::Hole { range: end - ATOM_LEN..end, width: art.width, above: art.above, below: art.below });
        self.arts.push(art);
    }
}

impl Flow<'_> {
    pub fn line_of(&mut self, text: &str, style: &TextStyle, line: f32) -> TextBlock {
        let text: String = text.chars().take(LONGEST_LABEL).map(|letter| if letter.is_control() { ' ' } else { letter }).collect();
        self.tools.fonts.layout(&text, style, &[], TextOptions { line_height: Some(line), ..TextOptions::default() }, self.tools.scale)
    }

    fn pill(&mut self, (lead, text): (&str, &str), around: &TextStyle, pill: &Pill) -> Art {
        let style = TextStyle { size: around.size * PILL_SCALE, color: pill.ink, ..around.clone() };
        let lead = self.line_of(lead, &TextStyle { color: STEP_INK, ..style.clone() }, PILL_LINE);
        let block = self.line_of(text, &style, PILL_LINE);
        let (above, height) = (baseline(&block), block.height());
        let area = Rect::new(0.0, -above, lead.width() + block.width() + 2.0 * PILL_PAD, height);
        let mut parts = vec![Part::Fill { area, color: pill.fill, radius: pill.radius }];
        parts.extend(pill.edge.map(|color| Part::Frame { area, color, radius: pill.radius, width: 1.0 }));
        let start = PILL_PAD + lead.width();
        parts.push(Part::Text { block: Box::new(lead), x: PILL_PAD, y: -above });
        parts.push(Part::Text { block: Box::new(block), x: start, y: -above });
        Art { width: area.width, above, below: height - above, parts }
    }

    fn sign(&mut self, atom: &Atom, around: &TextStyle) -> Art {
        let signed = atom.is_signed();
        let style = TextStyle { size: around.size * SIGN_SCALE, italic: signed, color: if signed { around.color } else { SIGN_INK }, ..around.clone() };
        let block = self.line_of(&atom.label(), &style, PILL_LINE);
        let below = block.height() - baseline(&block) + SIGN_PAD.1 + SIGN_LINE;
        let (inner, picture) = match &atom.picture {
            Some(picture) => {
                let (width, height) = self.tools.pictures.natural(picture);
                let shrink = (SIGN_PICTURE.0 / width).min(SIGN_PICTURE.1 / height).min(1.0);
                ((width * shrink, height * shrink), Some(picture.clone()))
            }
            None => ((block.width(), block.height()), None),
        };
        let width = (inner.0 + 2.0 * SIGN_PAD.0).max(SIGN_LEAST);
        let height = inner.1 + 2.0 * SIGN_PAD.1 + SIGN_LINE;
        let above = height - below;
        let (left, top) = (SIGN_PAD.0, SIGN_PAD.1 - above);
        let mut parts = Vec::new();
        if !signed {
            parts.push(Part::Fill { area: Rect::new(0.0, -above, width, height), color: SIGN_FILL, radius: 0.0 });
        }
        parts.push(Part::Fill { area: Rect::new(0.0, below - SIGN_LINE, width, SIGN_LINE), color: FILE_INK, radius: 0.0 });
        parts.push(match picture {
            Some(picture) => Part::Picture { picture, area: Rect::new(left, top, inner.0, inner.1) },
            None => Part::Text { block: Box::new(block), x: left, y: top },
        });
        Art { width, above, below, parts }
    }

    fn merged(&self, (offset, atom): (usize, &Atom), look: &RunLook) -> (String, RunLook) {
        let labels = self.tools.labels;
        let value = labels.known(&self.path, offset).map(|value| value.replace(|letter: char| letter.is_control() && letter != '\n', " "));
        let is_step = atom.kind == AtomKind::MergeBlock && matches!(atom.word("kind").as_str(), "" | "next" | "nextif" | "skipif");
        let (ink, usual) = match (&value, is_step) {
            (Some(_), _) => (VALUE_INK, VALUE_FILL),
            (None, true) => (STEP_INK, STEP_FILL),
            (None, false) => (MERGE_INK, MERGE_FILL),
        };
        let wash = match labels.merge {
            MergeLook::Usual => Some(usual),
            MergeLook::Lit => Some(LIT_FILL),
            MergeLook::Bare => look.wash,
        };
        let mut own = RunLook { text: TextStyle { color: ink, ..look.text.clone() }, wash, ..look.clone() };
        if value.is_none() {
            own.text.size *= MERGE_SCALE;
        }
        (value.unwrap_or_else(|| atom.label().replace(char::is_control, " ")), own)
    }

    pub fn atom(&mut self, ready: &mut Prepared, (at, offset, room): (usize, usize, f32), atom: &Atom, look: &RunLook) {
        let word = self.tools.labels.word(&self.path, offset).replace(char::is_control, " ");
        let place = (at, ATOM_LEN);
        let tinted = |color, wash| RunLook { text: TextStyle { color, ..look.text.clone() }, wash, ..look.clone() };
        match atom.kind {
            AtomKind::Note => ready.swap(place, &word, &raised(look)),
            AtomKind::Citation => ready.swap(place, &word, &tinted(REFERENCE, look.wash)),
            AtomKind::CrossRef => ready.swap(place, &word, &RunLook { underline: Some((LineStyle::Dotted, None)), ..tinted(REFERENCE, look.wash) }),
            AtomKind::DocField => ready.swap(place, &word, &RunLook { wash: look.wash.or(Some(FIELD_FILL)), ..look.clone() }),
            AtomKind::MergeField | AtomKind::MergeBlock => {
                let (text, own) = self.merged((offset, atom), look);
                ready.swap(place, &text, &own);
            }
            AtomKind::IndexEntry | AtomKind::AuthorityEntry => ready.swap(place, "", look),
            AtomKind::Bookmark => ready.hole(flag(), look),
            AtomKind::Chip => {
                let art = self.pill(("", &atom.label()), &look.text, &chip_look(&atom.word("kind")));
                ready.hole(art, look);
            }
            AtomKind::File => {
                let pill = Pill { fill: FILE_FILL, ink: FILE_INK, edge: Some(FILE_EDGE), radius: FILE_RADIUS };
                let art = self.pill(("Tệp: ", &atom.label()), &look.text, &pill);
                ready.hole(art, look);
            }
            AtomKind::Sign => {
                let art = self.sign(atom, &look.text);
                ready.hole(art, look);
            }
            AtomKind::Equation => {
                if !self.equation(ready, atom, look, (&word, room)) {
                    ready.swap(place, &atom.label().replace(char::is_control, " "), look);
                }
            }
        }
    }
}

fn raised(look: &RunLook) -> RunLook {
    let size = if look.script == Script::Plain { look.text.size * SCRIPT_SCALE } else { look.text.size };
    RunLook { text: TextStyle { size, bold: true, color: ACCENT, ..look.text.clone() }, script: Script::Raised, ..look.clone() }
}
