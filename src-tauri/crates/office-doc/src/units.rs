use crate::art::{Art, Placed};
use crate::breaks::{BreakKind, Turn};
use crate::effects::{LineStyle, Shadow};
use crate::floats::Float;
use crate::inline::Picture;
use crate::look::Border;
use crate::node::Node;
use crate::shown::Swaps;
use crate::tree::Path;
use crate::turned::Turned;
use office_paint::{Color, Rect, TextBlock};
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Margin {
    pub loose: f32,
    pub fixed: f32,
}

pub struct Unit {
    pub path: Path,
    pub gap: f32,
    pub x: f32,
    pub width: f32,
    pub height: f32,
    pub bands: Vec<Band>,
    pub marker: Option<Marker>,
    pub keep_next: bool,
    pub break_before: bool,
    pub numbered: bool,
    pub reach: f32,
    pub part: Option<Range<usize>>,
    pub body: UnitBody,
}

pub enum UnitBody {
    Text(TextUnit),
    Row(RowUnit),
    Rule,
    PageBreak(BreakKind),
    Card(Card),
}

pub struct Card {
    pub art: Art,
    pub line: Option<usize>,
}

#[derive(Clone, Copy, Debug)]
pub struct Band {
    pub x: f32,
    pub width: f32,
    pub above: f32,
    pub below: f32,
}

pub enum MarkerShape {
    Disc,
    Circle,
    Square,
    Check(bool),
    Text(Box<TextBlock>),
}

pub struct Marker {
    pub shape: MarkerShape,
    pub color: Color,
    pub size: f32,
    pub edge: f32,
    pub item: Path,
}

#[derive(Clone, Copy, Debug)]
pub struct LineSpot {
    pub piece: usize,
    pub line: usize,
    pub top: f32,
    pub bottom: f32,
}

pub struct TextUnit {
    pub pieces: Vec<TextPiece>,
    pub lines: Vec<LineSpot>,
    pub art: Vec<Placed>,
    pub floats: Vec<Afloat>,
    pub pad: (f32, f32),
    pub fill: Option<Color>,
    pub border: Option<Border>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    Side,
    Front,
    Behind,
}

pub struct Afloat {
    pub range: Range<usize>,
    pub line: usize,
    pub picture: Arc<Picture>,
    pub area: Rect,
    pub layer: Layer,
}

pub struct TextPiece {
    pub range: Range<usize>,
    pub y: f32,
    pub height: f32,
    pub body: PieceBody,
}

pub enum PieceBody {
    Text(Box<Words>),
    Image { picture: Arc<Picture>, x: f32, top: f32, width: f32, height: f32 },
}

pub struct Words {
    pub block: TextBlock,
    pub x: f32,
    pub scripts: Vec<(TextBlock, f32)>,
    pub shadows: Vec<(Shadow, TextBlock)>,
    pub washes: Vec<(Range<usize>, Color)>,
    pub underlines: Vec<Underline>,
    pub swaps: Swaps,
}

pub struct Underline {
    pub range: Range<usize>,
    pub style: LineStyle,
    pub color: Color,
}

#[derive(Default)]
pub struct RowUnit {
    pub cells: Vec<CellBox>,
    pub table: usize,
    pub repeats: bool,
    pub art: Vec<Drawn>,
    pub layer: Option<Layer>,
}

pub struct Drawn {
    pub picture: Arc<Picture>,
    pub area: Rect,
}

pub struct CellBox {
    pub x: f32,
    pub width: f32,
    pub height: f32,
    pub fill: Option<Color>,
    pub borders: [Option<(i32, Color)>; 4],
    pub radius: f32,
    pub units: Vec<(f32, Unit)>,
    pub node: Option<Arc<Node>>,
    pub natural: f32,
    pub shift: f32,
    pub turn: Option<Turned>,
}

pub struct Laid {
    pub lead: Margin,
    pub trail: Margin,
    pub units: Vec<Unit>,
    pub floats: Vec<Float>,
}

pub struct UnitSize {
    pub gap: f32,
    pub height: f32,
    pub reach: f32,
    pub over: f32,
    pub lines: Box<[f32]>,
    pub notes: Vec<(usize, f32)>,
    pub keep_next: bool,
    pub break_before: bool,
    pub turn: Option<Turn>,
    pub numbered: bool,
    pub starts_section: bool,
    pub repeats: Option<bool>,
    pub table: usize,
}

pub struct Measure {
    pub lead: Margin,
    pub trail: Margin,
    pub units: Box<[UnitSize]>,
}

impl Laid {
    pub fn measure(&self) -> Measure {
        Measure { lead: self.lead, trail: self.trail, units: self.units.iter().map(Unit::size).collect() }
    }
}

impl Unit {
    fn size(&self) -> UnitSize {
        let lines = match &self.body {
            UnitBody::Text(text) if text.lines.len() > 1 => text.lines.iter().map(|line| line.bottom).collect(),
            _ => Box::default(),
        };
        let row = match &self.body {
            UnitBody::Row(row) => Some(row),
            _ => None,
        };
        let broken = if let UnitBody::PageBreak(kind) = &self.body { Some(*kind) } else { None };
        UnitSize {
            gap: self.gap,
            height: self.height,
            reach: self.reach.max(self.height),
            over: row.map_or(0.0, RowUnit::over),
            lines,
            notes: Vec::new(),
            keep_next: self.keep_next,
            break_before: self.break_before,
            turn: broken.and_then(BreakKind::turn),
            numbered: self.numbered,
            starts_section: broken.is_some_and(BreakKind::starts_section),
            repeats: row.map(|row| row.repeats),
            table: row.map_or(0, |row| row.table),
        }
    }

    pub fn lines(&self) -> Range<usize> {
        self.part.clone().unwrap_or(0..self.text().map_or(1, |text| text.lines.len()))
    }

    pub fn text(&self) -> Option<&TextUnit> {
        match &self.body {
            UnitBody::Text(text) => Some(text),
            _ => None,
        }
    }

    pub fn row(&self) -> Option<&RowUnit> {
        match &self.body {
            UnitBody::Row(row) => Some(row),
            _ => None,
        }
    }
}
