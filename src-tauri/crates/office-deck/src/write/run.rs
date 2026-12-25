use super::paint::{self, emu, solid};
use super::ranges::{font_size, switch, word, Piece};
use crate::css;
use crate::js::{self, Lookup, Object};
use crate::xml::{escape, escape_attribute};

const FONT: &str = "Segoe UI";
const LANGUAGE: &str = "vi-VN";
const BASELINE_UNIT: f64 = 1000.0;
const MAX_BASELINE: f64 = 100.0;
const SIZES: std::ops::RangeInclusive<f64> = 100.0..=400_000.0;
const FAINTEST: f64 = 0.02;
const GLOW_RADIUS: f64 = 8.0;
const GLOW_STRENGTH: f64 = 0.6;

#[derive(Clone, Default)]
pub struct Look {
    pub size: f64,
    pub face: String,
    pub paint: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: Option<bool>,
    pub strike: bool,
    pub caps: Option<&'static str>,
    pub baseline: f64,
    pub spacing: f64,
    pub highlight: Option<String>,
    pub outline: String,
    pub glow: String,
    pub link: String,
}

pub struct Defaults {
    pub color: &'static str,
    pub size: f64,
    pub align: &'static str,
    pub anchor: &'static str,
    pub bold: bool,
}

pub fn font_face(stack: Option<&str>) -> String {
    let name = stack.map(|stack| stack.replace(['\'', '"'], "")).unwrap_or_default();
    let name = name.split(',').next().unwrap_or_default().trim();
    if name.is_empty() { FONT.to_owned() } else { name.to_owned() }
}

fn caps(name: Option<&str>) -> Option<&'static str> {
    match name {
        Some("all") => Some("all"),
        Some("small") => Some("small"),
        _ => None,
    }
}

fn visible(element: &Object) -> f64 {
    element.float("opacity").unwrap_or(1.0).clamp(FAINTEST, 1.0)
}

fn is_bold(element: &Object) -> Option<bool> {
    let weight = element.get("fontWeight")?;
    let heavy = weight.as_f64().or_else(|| weight.as_str()?.parse().ok()).is_some_and(|weight| weight >= 600.0);
    Some(heavy || weight.as_str() == Some("bold"))
}

impl Look {
    pub fn plain(hex: &str, size: f64) -> Self {
        Self { size, face: FONT.to_owned(), paint: solid(hex, 1.0), ..Self::default() }
    }

    pub fn bold(self) -> Self {
        Self { bold: true, ..self }
    }

    pub fn face(self, face: &str) -> Self {
        Self { face: face.to_owned(), ..self }
    }

    pub fn of(element: &Object, defaults: &Defaults) -> Self {
        let decoration = element.text("textDecoration").unwrap_or_default();
        let opacity = visible(element);
        let plain = || paint::css_solid(element.text("color"), opacity).unwrap_or_else(|| solid(defaults.color, opacity));
        let outline = element.text("textOutline").and_then(css::parse);
        let glow = element.text("textGlow").and_then(css::parse);
        Self {
            size: font_size(element).unwrap_or(defaults.size),
            face: font_face(element.text("fontFamily")),
            paint: paint::gradient(element.text("textGradient"), opacity).unwrap_or_else(plain),
            bold: is_bold(element).unwrap_or(defaults.bold),
            italic: element.text("fontStyle") == Some("italic"),
            underline: (decoration == "underline").then_some(true),
            strike: decoration == "line-through" || element.flag("strikethrough"),
            caps: caps(element.text("textCaps")),
            spacing: element.float("letterSpacing").unwrap_or(0.0),
            highlight: element.text("highlight").and_then(css::parse),
            outline: outline.map(|hex| format!("<a:ln w=\"{}\">{}</a:ln>", emu(1.0), solid(&hex, 1.0))).unwrap_or_default(),
            glow: glow.map(|hex| format!("<a:effectLst><a:glow rad=\"{}\">{}</a:glow></a:effectLst>", emu(GLOW_RADIUS), paint::color(&hex, GLOW_STRENGTH))).unwrap_or_default(),
            ..Self::default()
        }
    }

    pub fn marked(&self, mark: &Object, element: &Object) -> Self {
        let own = |name: &str, fallback: bool| switch(mark, name).unwrap_or(fallback);
        Self {
            size: font_size(mark).unwrap_or(self.size),
            face: word(mark, "fontFamily").map_or_else(|| self.face.clone(), |stack| font_face(Some(stack))),
            paint: paint::css_solid(word(mark, "color"), visible(element)).unwrap_or_else(|| self.paint.clone()),
            bold: own("bold", self.bold),
            italic: own("italic", self.italic),
            underline: switch(mark, "underline").or(self.underline),
            strike: own("strike", self.strike),
            caps: caps(mark.text("caps")).or(self.caps),
            baseline: mark.float("baseline").unwrap_or(0.0).clamp(-MAX_BASELINE, MAX_BASELINE),
            highlight: word(mark, "highlight").map_or_else(|| self.highlight.clone(), css::parse),
            ..self.clone()
        }
    }

    pub fn piece(&self, piece: &Piece, element: &Object) -> Self {
        let mut look = piece.mark.map_or_else(|| self.clone(), |mark| self.marked(mark, element));
        if let Some(link) = piece.link {
            let own = paint::css_solid(link.text("color"), visible(element));
            let marked = piece.mark.is_some_and(|mark| word(mark, "color").is_some());
            look.paint = own.unwrap_or(if marked { look.paint } else { String::new() });
            look.underline = switch(link, "underline").or(look.underline);
        }
        look
    }

    pub fn xml(&self, tag: &str) -> String {
        let flag = |on: bool, text: &str| if on { format!(" {text}") } else { String::new() };
        let size = js::round(self.size * 100.0).clamp(*SIZES.start(), *SIZES.end());
        let mut attributes = format!(" lang=\"{LANGUAGE}\" sz=\"{size}\"");
        attributes += &flag(self.bold, "b=\"1\"");
        attributes += &flag(self.italic, "i=\"1\"");
        attributes += self.underline.map_or("", |on| if on { " u=\"sng\"" } else { " u=\"none\"" });
        attributes += &flag(self.strike, "strike=\"sngStrike\"");
        attributes += &self.caps.map(|caps| format!(" cap=\"{caps}\"")).unwrap_or_default();
        attributes += &flag(self.spacing != 0.0, &format!("spc=\"{}\"", js::round(self.spacing * 100.0).clamp(-400_000.0, 400_000.0)));
        attributes += &flag(self.baseline != 0.0, &format!("baseline=\"{}\"", js::round(self.baseline * BASELINE_UNIT)));
        let highlight = self.highlight.as_ref().map(|hex| format!("<a:highlight>{}</a:highlight>", paint::color(hex, 1.0))).unwrap_or_default();
        let face = escape_attribute(&self.face);
        let fonts: String = ["latin", "ea", "cs"].iter().map(|name| format!("<a:{name} typeface=\"{face}\"/>")).collect();
        let link = if tag == "a:rPr" { self.link.as_str() } else { "" };
        format!("<{tag}{attributes} dirty=\"0\">{}{}{}{highlight}{fonts}{link}</{tag}>", self.outline, self.paint, self.glow)
    }

    pub fn run(&self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        format!("<a:r>{}<a:t>{}</a:t></a:r>", self.xml("a:rPr"), escape(text))
    }
}
