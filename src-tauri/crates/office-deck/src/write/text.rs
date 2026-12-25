use super::lines::{self, Line, Marker};
use super::page::Page;
use super::paint::emu;
use super::ranges::{Piece, Ranges};
use super::run::{Defaults, Look};
use crate::dates;
use crate::js::{self, Lookup, Object};
use crate::omml;
use crate::xml::{self, escape, escape_attribute};

const INDENT_STEP: f64 = 28.0;
const MAX_LEVEL: f64 = 8.0;
const MAX_SPACE: f64 = 1584.0;
const LEAST_SPACING: f64 = 0.6;
const LINE_UNIT: f64 = 1.2;
const PERCENT: f64 = 100_000.0;
const COLUMN_GAP: &str = "228600";
const MAX_COLUMNS: f64 = 16.0;
const MATH_NAMESPACE: &str = "http://schemas.microsoft.com/office/drawing/2010/main";
const NUMBER_FIELD: &str = "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}";
const DATE_FIELD: &str = "{5B1C7E9A-3D42-4F0B-9C61-8A7E2D5F1B34}";
pub const DEFAULT_DATE: &str = "dd/MM/yyyy";

pub const TEXT_DEFAULTS: Defaults = Defaults { color: "000000", size: 18.0, align: "left", anchor: "top", bold: false };
pub const SHAPE_DEFAULTS: Defaults = Defaults { color: "FFFFFF", size: 16.0, align: "center", anchor: "middle", bold: true };

#[derive(Clone, Default)]
pub struct Body {
    pub plain: String,
    pub math: Option<String>,
}

pub struct Frame {
    pub insets: Option<[f64; 4]>,
    pub anchor: &'static str,
    pub extra: String,
}

impl Frame {
    pub fn even(inset: f64, anchor: &'static str) -> Self {
        Self { insets: Some([inset; 4]), anchor, extra: String::new() }
    }

    fn xml(&self) -> String {
        let insets = self.insets.map(|sides| ["lIns", "tIns", "rIns", "bIns"].iter().zip(sides).map(|(name, side)| format!(" {name}=\"{}\"", emu(side))).collect::<String>()).unwrap_or_default();
        format!("<a:bodyPr wrap=\"square\"{insets} rtlCol=\"0\" anchor=\"{}\"{}><a:noAutofit/></a:bodyPr>", self.anchor, self.extra)
    }
}

pub fn anchor(name: &str) -> &'static str {
    match name {
        "middle" => "ctr",
        "bottom" => "b",
        _ => "t",
    }
}

pub fn align(name: &str) -> &'static str {
    match name {
        "center" => "ctr",
        "right" => "r",
        "justify" => "just",
        _ => "l",
    }
}

pub fn body(frame: &Frame, paragraphs: &str) -> String {
    format!("<p:txBody>{}<a:lstStyle/>{paragraphs}</p:txBody>", frame.xml())
}

pub fn paragraph(align: &str, runs: &str, end: &Look) -> String {
    format!("<a:p><a:pPr marL=\"0\" indent=\"0\" algn=\"{align}\"><a:buNone/></a:pPr>{runs}{}</a:p>", end.xml("a:endParaRPr"))
}

pub fn simple(frame: &Frame, align: &str, lines: &[(String, Look)]) -> Body {
    let paragraphs: String = lines.iter().flat_map(|(text, look)| text.split('\n').map(move |line| paragraph(align, &look.run(line), look))).collect();
    Body { plain: body(frame, &paragraphs), math: None }
}

fn frame_of(element: &Object, defaults: &Defaults, insets: Option<[f64; 4]>) -> Frame {
    let direction = match element.text("textDirection") {
        Some("rotate-90") => " vert=\"vert\"",
        Some("rotate-270") => " vert=\"vert270\"",
        Some("stacked") => " vert=\"wordArtVert\"",
        _ => "",
    };
    let columns = js::round(element.float("textColumns").unwrap_or(1.0)).min(MAX_COLUMNS);
    let columns = if columns > 1.0 { format!(" numCol=\"{columns}\" spcCol=\"{COLUMN_GAP}\"") } else { String::new() };
    Frame { insets, anchor: anchor(element.filled("verticalAlign").unwrap_or(defaults.anchor)), extra: format!("{direction}{columns}") }
}

fn spacing(height: f64) -> String {
    let share = js::hundredth(height / LINE_UNIT).max(LEAST_SPACING);
    format!("<a:lnSpc><a:spcPct val=\"{}\"/></a:lnSpc>", js::round(share * PERCENT))
}

fn gap(tag: &str, format: Option<&Object>, name: &str) -> String {
    let size = format.and_then(|format| format.float(name)).filter(|size| *size > 0.0 && *size <= MAX_SPACE);
    size.map(|size| format!("<a:{tag}><a:spcPts val=\"{}\"/></a:{tag}>", js::round(size * 100.0))).unwrap_or_default()
}

fn bullet(marker: Option<&Marker>) -> String {
    match marker {
        None => "<a:buNone/>".to_owned(),
        Some(Marker::Sign(sign)) => format!("<a:buFont typeface=\"Arial\"/><a:buChar char=\"{}\"/>", escape_attribute(&sign.to_string())),
        Some(Marker::Number { style, start }) => {
            let start = if *start == 1 { String::new() } else { format!(" startAt=\"{start}\"") };
            format!("<a:buFont typeface=\"+mj-lt\"/><a:buAutoNum type=\"{style}\"{start}/>")
        }
    }
}

fn line_properties(line: &Line, element: &Object, defaults: &Defaults) -> String {
    let format = line.format;
    let own = format.and_then(|format| format.text("textAlign")).filter(|name| matches!(*name, "left" | "center" | "right" | "justify"));
    let side = align(own.or(element.filled("textAlign")).unwrap_or(defaults.align));
    let (margin, indent) = match &line.marker {
        Some(marker) => (marker.step() * (line.level + 1) as f64, -marker.step()),
        None => (INDENT_STEP * line.level as f64, 0.0),
    };
    let level = if line.level > 0 { format!(" lvl=\"{}\"", line.level) } else { String::new() };
    let rtl = if format.is_some_and(|format| format.flag("rtl")) { " rtl=\"1\"" } else { "" };
    let height = format.and_then(|format| format.float("lineHeight")).filter(|height| *height > 0.0).or_else(|| element.float("lineHeight").filter(|height| *height > 0.0));
    let spaces = height.map(spacing).unwrap_or_default() + &gap("spcBef", format, "spaceBefore") + &gap("spcAft", format, "spaceAfter");
    format!("<a:pPr marL=\"{}\"{level} indent=\"{}\" algn=\"{side}\"{rtl}>{spaces}{}</a:pPr>", emu(margin), emu(indent), bullet(line.marker.as_ref()))
}

fn equation(piece: &Piece) -> Option<String> {
    let root = xml::parse(piece.mark?.filled("equation")?).ok()?;
    let clean = omml::equation_xml(&root);
    (!clean.is_empty()).then(|| format!("<a14:m xmlns:m=\"{}\">{clean}</a14:m>", omml::MATH))
}

fn field(element: &Object, look: &Look, shown: &str) -> Option<String> {
    match element.text("field")? {
        "slide-number" => Some(number_field(look, shown)),
        "date" => Some(date_field(element.filled("fieldFormat"), look, shown)),
        _ => None,
    }
}

pub fn number_field(look: &Look, shown: &str) -> String {
    format!("<a:fld id=\"{NUMBER_FIELD}\" type=\"slidenum\">{}<a:t>{}</a:t></a:fld>", look.xml("a:rPr"), escape(shown))
}

pub fn date_field(format: Option<&str>, look: &Look, shown: &str) -> String {
    let kind = dates::field_type(format.unwrap_or(DEFAULT_DATE));
    format!("<a:fld id=\"{DATE_FIELD}\" type=\"datetime{kind}\">{}<a:t>{}</a:t></a:fld>", look.xml("a:rPr"), escape(shown))
}

pub fn insets(element: &Object) -> [f64; 4] {
    const PADDING: f64 = 8.0;
    const SHARE: f64 = 0.75;
    let side = js::round(element.float("padding").unwrap_or(PADDING).max(0.0) * SHARE);
    let level = element.float("indentLevel").unwrap_or(0.0).clamp(0.0, MAX_LEVEL);
    let indent = if element.flag("isBullet") { 0.0 } else { level * INDENT_STEP };
    [side + indent, side, side, side]
}

impl<'a> Page<'a> {
    pub fn shown_text(&self, element: &'a Object) -> String {
        match element.text("field") {
            Some("slide-number") => self.number().to_string(),
            Some(_) => self.deck.date_text(element.filled("fieldFormat").unwrap_or(DEFAULT_DATE)),
            None => element.text("text").unwrap_or_default().to_owned(),
        }
    }

    pub fn rich_text(&mut self, element: &'a Object, defaults: &Defaults, insets: Option<[f64; 4]>) -> Body {
        let base = Look::of(element, defaults);
        let frame = frame_of(element, defaults, insets);
        let shown = self.shown_text(element);
        if let Some(field) = field(element, &base, &shown) {
            let line = Line { from: 0, to: 0, marker: None, level: 0, format: None };
            let paragraph = format!("<a:p>{}{field}{}</a:p>", line_properties(&line, element, defaults), base.xml("a:endParaRPr"));
            return Body { plain: body(&frame, &paragraph), math: None };
        }
        let text = element.text("text").unwrap_or_default();
        let ranges = Ranges::new(text, element);
        let (mut plain, mut math, mut has_math) = (String::new(), String::new(), false);
        for line in lines::read(text, element, &ranges) {
            let open = format!("<a:p>{}", line_properties(&line, element, defaults));
            let close = format!("{}</a:p>", base.xml("a:endParaRPr"));
            let (runs, formulas) = self.runs(&ranges.pieces(line.from, line.to), &base, element);
            has_math |= formulas.is_some();
            math += &format!("{open}{}{close}", formulas.as_ref().unwrap_or(&runs));
            plain += &format!("{open}{runs}{close}");
        }
        Body { plain: body(&frame, &plain), math: has_math.then(|| body(&frame, &math)) }
    }

    fn runs(&mut self, pieces: &[Piece<'a>], base: &Look, element: &Object) -> (String, Option<String>) {
        let (mut plain, mut math, mut has_math) = (String::new(), String::new(), false);
        for piece in pieces {
            let mut look = base.piece(piece, element);
            look.link = piece.link.map(|link| self.text_link(link, !look.paint.is_empty())).unwrap_or_default();
            let run = look.run(piece.text);
            let formula = equation(piece);
            has_math |= formula.is_some();
            math += formula.as_ref().unwrap_or(&run);
            plain += &run;
        }
        (plain, has_math.then_some(math))
    }
}

pub fn with_math(plain: String, math: Option<String>) -> String {
    let Some(math) = math else { return plain };
    format!("<mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\"><mc:Choice xmlns:a14=\"{MATH_NAMESPACE}\" Requires=\"a14\">{math}</mc:Choice><mc:Fallback>{plain}</mc:Fallback></mc:AlternateContent>")
}
