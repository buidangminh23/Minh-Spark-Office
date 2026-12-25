use crate::arrange::Vertical;
use crate::backdrop::Backdrop;
use crate::trackart::Tints;
use crate::trim::Effect;
use crate::fields::Fields;
use crate::linenumbers::LineNumbers;
use crate::look::{color, StyleDef, INK, POINT};
use office_paint::{Color, TextStyle};
use serde_json::Value as Json;
use std::collections::HashMap;

const BODY_POINTS: f32 = 12.0;
const MARGIN: f32 = 96.0;
const PER_MILLIMETRE: f32 = 96.0 / 25.4;
const BORDER_WIDTH: i32 = 2;
const COLUMN_GAP: f32 = 32.0;
const MOST_COLUMNS: f64 = 12.0;

const PAPERS: [(&str, f32, f32); 35] = [
    ("A4", 210.0, 297.0),
    ("A3", 297.0, 420.0),
    ("A5", 148.0, 210.0),
    ("A6", 105.0, 148.0),
    ("A7", 74.0, 105.0),
    ("A2", 420.0, 594.0),
    ("A1", 594.0, 841.0),
    ("A0", 841.0, 1189.0),
    ("B5", 176.0, 250.0),
    ("B4", 250.0, 353.0),
    ("B6", 125.0, 176.0),
    ("B3", 353.0, 500.0),
    ("JISB5", 182.0, 257.0),
    ("JISB4", 257.0, 364.0),
    ("JISB6", 128.0, 182.0),
    ("Letter", 215.9, 279.4),
    ("Legal", 215.9, 355.6),
    ("Executive", 184.15, 266.7),
    ("Statement", 139.7, 215.9),
    ("Tabloid", 279.4, 431.8),
    ("Folio", 215.9, 330.2),
    ("F4", 210.0, 330.0),
    ("GovLetter", 203.2, 266.7),
    ("Quarto", 215.0, 275.0),
    ("DL", 110.0, 220.0),
    ("C4", 229.0, 324.0),
    ("C5", 162.0, 229.0),
    ("C6", 114.0, 162.0),
    ("Env10", 104.8, 241.3),
    ("Monarch", 98.4, 190.5),
    ("Photo4x6", 101.6, 152.4),
    ("Photo5x7", 127.0, 177.8),
    ("Photo8x10", 203.2, 254.0),
    ("Hagaki", 100.0, 148.0),
    ("Index3x5", 76.2, 127.0),
];

const BUILT_IN: &str = r##"{
"normal":{"after":6,"line":1.5},
"title":{"size":28,"color":"#1f3864","align":"center","after":12,"line":1.15},
"subtitle":{"size":14,"color":"#5a6478","align":"center","after":12,"line":1.2},
"h1":{"size":24,"bold":true,"color":"#1f3864","before":18,"after":9,"line":1.2},
"h2":{"size":18,"bold":true,"color":"#2b579a","before":18,"after":6,"line":1.25},
"h3":{"size":15,"bold":true,"color":"#1f3864","before":12,"after":6,"line":1.3},
"h4":{"size":13,"bold":true,"italic":true,"color":"#2b579a","before":12,"after":3,"line":1.3},
"h5":{"size":12,"bold":true,"color":"#5a6478","before":9,"after":3,"line":1.3},
"h6":{"size":12,"italic":true,"color":"#586071","before":9,"after":3,"line":1.3},
"quote":{"italic":true,"color":"#555f73","after":6}
}"##;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PageBorder {
    Single,
    Double,
    Shadow,
    Dashed,
    Dotted,
    Thick,
}

impl PageBorder {
    fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "single" => Self::Single,
            "double" => Self::Double,
            "shadow" => Self::Shadow,
            "dashed" => Self::Dashed,
            "dotted" => Self::Dotted,
            "thick" => Self::Thick,
            _ => return None,
        })
    }
}

pub struct Sheet {
    pub width: f32,
    pub height: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
    pub color: Color,
    pub border: Option<(PageBorder, Color, i32)>,
    pub text: TextStyle,
    pub backdrop: Backdrop,
    pub numbers: Option<LineNumbers>,
    pub vertical: Vertical,
    pub effect: Effect,
    pub tints: Tints,
    pub columns: usize,
    pub column_gap: f32,
    pub column_line: bool,
    pub mirrored: bool,
    pub first_number: usize,
    styles: HashMap<String, StyleDef>,
}

fn paper(page: &Fields) -> (f32, f32) {
    let size = page.text("size").unwrap_or_default();
    let found = PAPERS.iter().find(|paper| paper.0 == size).unwrap_or(&PAPERS[0]);
    let (width, height) = ((found.1 * PER_MILLIMETRE).round(), (found.2 * PER_MILLIMETRE).round());
    if page.text("orientation").as_deref() == Some("landscape") { (height, width) } else { (width, height) }
}

fn read_styles(page: &Fields) -> HashMap<String, StyleDef> {
    let built_in = serde_json::from_str::<Json>(BUILT_IN).unwrap_or_default();
    let own = page.json("styles").unwrap_or_default();
    let entries = |json: &Json| json.as_object().into_iter().flatten().map(|(id, def)| (id.clone(), StyleDef::read(def))).collect::<Vec<_>>();
    entries(&built_in).into_iter().chain(entries(&own)).collect()
}

impl Sheet {
    pub fn read(page: &Fields) -> Self {
        let (width, height) = paper(page);
        let margins = page.json("margins").unwrap_or_default();
        let margin = |side: &str| margins[side].as_f64().map_or(MARGIN, |margin| margin.max(0.0) as f32);
        let border = page.text("pageBorder").and_then(|name| PageBorder::parse(&name)).map(|kind| {
            let ink = page.text("pageBorderColor").and_then(|text| color(&text)).unwrap_or(Color::rgb(0x33, 0x41, 0x55));
            (kind, ink, page.number("pageBorderWidth").map_or(BORDER_WIDTH, |width| width.round().max(1.0) as i32))
        });
        Self {
            width,
            height,
            top: margin("top"),
            right: margin("right"),
            bottom: margin("bottom"),
            left: margin("left"),
            color: page.text("pageColor").and_then(|text| color(&text)).unwrap_or(Color::WHITE),
            border,
            text: TextStyle {
                family: page.text("fontFamily").unwrap_or_default(),
                size: page.number("fontSize").filter(|size| *size > 0.0).map_or(BODY_POINTS, |size| size as f32) * POINT,
                color: INK,
                ..TextStyle::default()
            },
            backdrop: Backdrop::read(page),
            numbers: LineNumbers::read(page),
            effect: Effect::read(page),
            tints: Tints::of(page),
            vertical: page.text("verticalAlign").map(|name| Vertical::parse(&name)).unwrap_or_default(),
            columns: page.number("columns").map_or(1, |columns| columns.clamp(1.0, MOST_COLUMNS) as usize),
            column_gap: page.number("columnGap").map_or(COLUMN_GAP, |gap| gap.max(0.0) as f32),
            column_line: page.raw("columnLine") != Some("false"),
            mirrored: page.flag("mirrorMargins"),
            first_number: page.number("pageNumberStart").map_or(1, |start| start.max(0.0) as usize),
            styles: read_styles(page),
        }
    }

    pub fn style(&self, id: &str) -> StyleDef {
        self.styles.get(id).cloned().unwrap_or_default()
    }

    pub fn content_width(&self) -> f32 {
        (self.width - self.left - self.right).max(1.0)
    }

    pub fn column_width(&self) -> f32 {
        ((self.content_width() - self.column_gap * (self.columns - 1) as f32) / self.columns as f32).max(1.0)
    }

    pub fn column_left(&self, column: usize) -> f32 {
        column as f32 * (self.column_width() + self.column_gap)
    }

    pub fn left_of(&self, page: usize) -> f32 {
        if self.mirrored && !page.is_multiple_of(2) { self.right } else { self.left }
    }

    pub fn content_bottom(&self) -> f32 {
        (self.height - self.bottom).max(self.top + 1.0)
    }
}
