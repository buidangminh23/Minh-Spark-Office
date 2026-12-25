use super::styles::Styles;
use crate::json::Mark;
use crate::units::{decimal, hex_color, number, TWIPS_PER_PX};
use crate::xml::Element;
use serde_json::{Map, Value};

pub const HIGHLIGHTS: [(&str, &str); 16] = [
    ("yellow", "#ffff00"),
    ("green", "#00ff00"),
    ("cyan", "#00ffff"),
    ("magenta", "#ff00ff"),
    ("blue", "#0000ff"),
    ("red", "#ff0000"),
    ("darkBlue", "#00008b"),
    ("darkCyan", "#008b8b"),
    ("darkGreen", "#006400"),
    ("darkMagenta", "#8b008b"),
    ("darkRed", "#8b0000"),
    ("darkYellow", "#808000"),
    ("darkGray", "#a9a9a9"),
    ("lightGray", "#d3d3d3"),
    ("black", "#000000"),
    ("white", "#ffffff"),
];

#[derive(Clone, Debug, Default)]
pub struct RunLook {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: bool,
    pub strike: bool,
    pub double_strike: bool,
    pub hidden: bool,
    pub caps: bool,
    pub small_caps: bool,
    pub size: Option<f64>,
    pub color: Option<String>,
    pub font: Option<String>,
    highlight: Option<&'static str>,
    background: Option<String>,
    spacing: Option<f64>,
    raised: Option<&'static str>,
    line: Option<&'static str>,
    line_color: Option<String>,
}

fn line_style(value: &str) -> Option<&'static str> {
    match value {
        "double" | "wavyDouble" => Some("double"),
        "dotted" | "dottedHeavy" => Some("dotted"),
        "dash" | "dashed" | "dashedHeavy" | "dashLong" | "dashLongHeavy" => Some("dashed"),
        "wave" | "wavy" | "wavyHeavy" => Some("wavy"),
        _ => None,
    }
}

impl RunLook {
    pub fn apply(&mut self, run: &Element, styles: &Styles) {
        let set = |slot: &mut bool, name: &str| *slot = run.flag(name).unwrap_or(*slot);
        self.bold = run.flag("b").or(self.bold);
        self.italic = run.flag("i").or(self.italic);
        set(&mut self.strike, "strike");
        set(&mut self.double_strike, "dstrike");
        set(&mut self.hidden, "vanish");
        set(&mut self.caps, "caps");
        set(&mut self.small_caps, "smallCaps");
        self.size = run.child("sz").and_then(|size| size.number("val")).filter(|size| *size > 0.0).map(|size| size / 2.0).or(self.size);
        self.spacing = run.child("spacing").and_then(|spacing| spacing.number("val")).or(self.spacing);
        self.font = styles.font(run.child("rFonts")).or_else(|| self.font.take());
        if let Some(line) = run.child("u") {
            self.underlined(line);
        }
        self.coloured(run, styles);
        if let Some(raised) = run.child_attr("vertAlign", "val") {
            self.raised = ["superscript", "subscript"].into_iter().find(|name| *name == raised);
        }
    }

    fn underlined(&mut self, line: &Element) {
        let value = line.attr("val").unwrap_or("single");
        self.line = line_style(value);
        self.line_color = hex_color(line.attr("color")).filter(|_| value != "none");
        self.underline = value != "none" && self.line.is_none();
    }

    fn coloured(&mut self, run: &Element, styles: &Styles) {
        if let Some(color) = run.child("color") {
            self.color = hex_color(color.attr("val")).or_else(|| styles.theme.color(color));
        }
        if let Some(shading) = run.child("shd") {
            self.background = hex_color(shading.attr("fill")).or_else(|| styles.theme.color(shading));
        }
        if let Some(value) = run.child_attr("highlight", "val") {
            self.highlight = HIGHLIGHTS.iter().find(|entry| entry.0 == value).map(|entry| entry.1);
        }
    }

    fn text_style(&self) -> Option<Mark> {
        let mut attrs = Map::new();
        let mut set = |name: &str, value: Option<String>| {
            if let Some(value) = value {
                attrs.insert(name.to_owned(), Value::from(value));
            }
        };
        set("color", self.color.clone());
        set("fontSize", self.size.map(|size| format!("{}pt", decimal(size))));
        set("fontFamily", self.font.as_ref().map(|font| format!("\"{font}\"")));
        set("backgroundColor", self.background.clone());
        set("letterSpacing", self.spacing.filter(|spacing| *spacing != 0.0).map(|spacing| format!("{}px", decimal(spacing / TWIPS_PER_PX))));
        set("textTransform", self.caps.then(|| "uppercase".to_owned()));
        set("fontVariant", self.small_caps.then(|| "small-caps".to_owned()));
        let styled = self.line.or_else(|| self.line_color.as_ref().map(|_| "solid"));
        set("underlineStyle", styled.map(str::to_owned));
        set("underlineColor", styled.and(self.line_color.clone()));
        (!attrs.is_empty()).then(|| Mark::new("textStyle", attrs))
    }

    pub fn marks(&self) -> Vec<Mark> {
        let plain = |name: &'static str, shown: bool| shown.then(|| Mark::new(name, Map::new()));
        let highlight = self.highlight.map(|color| Mark::new("highlight", Map::from_iter([("color".to_owned(), Value::from(color))])));
        let marks = [
            self.text_style(),
            plain("bold", self.bold == Some(true)),
            plain("italic", self.italic == Some(true)),
            plain("strike", self.strike || self.double_strike),
            plain("underline", self.underline && self.line_color.is_none()),
            highlight,
            self.raised.map(|name| Mark::new(name, Map::new())),
        ];
        marks.into_iter().flatten().collect()
    }

    pub fn definition(&self) -> Map<String, Value> {
        let mut out = Map::new();
        let mut set = |name: &str, value: Option<Value>| {
            if let Some(value) = value {
                out.insert(name.to_owned(), value);
            }
        };
        set("font", self.font.clone().map(Value::from));
        set("size", self.size.map(number));
        set("color", self.color.clone().map(Value::from));
        set("bold", Some(Value::from(self.bold == Some(true))));
        set("italic", Some(Value::from(self.italic == Some(true))));
        set("underline", self.underline.then(|| Value::from(true)));
        set("caps", self.caps.then(|| Value::from(true)));
        out
    }
}
