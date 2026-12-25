use super::levels::Place;
use crate::json::Attrs;
use crate::units::{hex_color, number, LINE_UNITS, LIST_STEP, TWIPS_PER_PT, TWIPS_PER_PX};
use crate::xml::Element;
use serde_json::{Map, Value};

const SIDES: [&str; 4] = ["top", "left", "bottom", "right"];
const DEFAULT_BORDER: &str = "#334155";
const DEFAULT_BORDER_SIZE: f64 = 8.0;
const BORDER_STEP: f64 = 6.0;
const AUTO_SPACING: f64 = 14.0;

#[derive(Clone, Debug, Default)]
pub struct ParaLook {
    pub align: Option<&'static str>,
    pub before: Option<f64>,
    pub after: Option<f64>,
    pub line: Option<f64>,
    left: Option<f64>,
    right: Option<f64>,
    first: Option<f64>,
    keep_next: bool,
    break_before: bool,
    no_line_numbers: bool,
    shading: Option<String>,
    borders: Vec<(&'static str, Element)>,
}

fn alignment(value: &str) -> Option<&'static str> {
    match value {
        "both" | "distribute" | "justify" | "lowKashida" | "mediumKashida" | "highKashida" | "thaiDistribute" => Some("justify"),
        "start" | "left" => Some("left"),
        "end" | "right" => Some("right"),
        "center" => Some("center"),
        _ => None,
    }
}

impl ParaLook {
    pub fn of<'a>(properties: impl IntoIterator<Item = &'a Element>, own: Option<&Element>, place: Option<Place>) -> Self {
        let mut look = Self::default();
        for element in properties {
            look.apply(element, place.is_none());
        }
        if let Some(own) = own {
            look.apply(own, true);
        }
        look.rest_on(place);
        look
    }

    fn rest_on(&mut self, place: Option<Place>) {
        let Some(place) = place.filter(|place| place.standard) else { return };
        if self.left == Some(place.left) && self.first.unwrap_or(place.first) == place.first {
            self.left = None;
            self.first = None;
        }
    }

    pub fn apply(&mut self, element: &Element, indented: bool) {
        self.align = element.child_attr("jc", "val").and_then(alignment).or(self.align);
        if let Some(spacing) = element.child("spacing") {
            self.spaced(spacing);
        }
        if let Some(indent) = element.child("ind").filter(|_| indented) {
            self.indented(indent);
        }
        self.keep_next = element.flag("keepNext").unwrap_or(self.keep_next);
        self.break_before = element.flag("pageBreakBefore").unwrap_or(self.break_before);
        self.no_line_numbers = element.flag("suppressLineNumbers").unwrap_or(self.no_line_numbers);
        if let Some(fill) = element.child_attr("shd", "fill") {
            self.shading = hex_color(Some(fill));
        }
        for side in element.child("pBdr").into_iter().flat_map(Element::elements) {
            self.bordered(side);
        }
    }

    fn spaced(&mut self, spacing: &Element) {
        let points = |name: &str, automatic: &str| match spacing.attr(automatic) {
            Some("1" | "true" | "on") => Some(AUTO_SPACING),
            _ => spacing.number(name).map(|twips| twips / TWIPS_PER_PT),
        };
        self.before = points("before", "beforeAutospacing").or(self.before);
        self.after = points("after", "afterAutospacing").or(self.after);
        if matches!(spacing.attr("lineRule"), None | Some("auto")) {
            self.line = spacing.number("line").map(|line| line / LINE_UNITS).or(self.line);
        }
    }

    fn indented(&mut self, indent: &Element) {
        let px = |names: [&str; 2]| names.iter().find_map(|name| indent.number(name)).map(|twips| twips / TWIPS_PER_PX);
        self.left = px(["left", "start"]).or(self.left);
        self.right = px(["right", "end"]).or(self.right);
        self.first = px(["firstLine", "firstLine"]).or(self.first);
        self.first = px(["hanging", "hanging"]).map(|hanging| -hanging).or(self.first);
    }

    fn bordered(&mut self, side: &Element) {
        let Some(name) = SIDES.into_iter().find(|name| side.is(name)) else { return };
        let hidden = matches!(side.attr("val"), Some("none" | "nil"));
        match self.borders.iter().position(|entry| entry.0 == name) {
            Some(at) if hidden => drop(self.borders.remove(at)),
            Some(at) => self.borders[at].1 = side.clone(),
            None if hidden => {}
            None => self.borders.push((name, side.clone())),
        }
    }

    pub fn attrs(&self) -> Attrs {
        let mut out = Map::new();
        let mut set = |name: &str, value: Option<Value>| {
            if let Some(value) = value {
                out.insert(name.to_owned(), value);
            }
        };
        let shown = |value: Option<f64>| value.filter(|value| *value != 0.0);
        set("textAlign", self.align.map(Value::from));
        set("spaceBefore", self.before.map(number));
        set("spaceAfter", self.after.map(number));
        set("lineHeight", self.line.map(number));
        set("indent", shown(self.left).map(|left| number(left / LIST_STEP)));
        set("indentRight", shown(self.right).map(number));
        set("firstLine", shown(self.first).map(number));
        set("keepNext", self.keep_next.then(|| Value::from(true)));
        set("pageBreakBefore", self.break_before.then(|| Value::from(true)));
        set("noLineNumbers", self.no_line_numbers.then(|| Value::from(true)));
        set("shading", self.shading.clone().map(Value::from));
        self.border_attrs(&mut out);
        out
    }

    fn border_attrs(&self, out: &mut Attrs) {
        let Some((_, sample)) = self.borders.first() else { return };
        let sides = if self.borders.len() == SIDES.len() { "box".to_owned() } else { self.borders.iter().map(|entry| entry.0).collect::<Vec<_>>().join(",") };
        let style = sample.attr("val").filter(|value| ["double", "dashed", "dotted"].contains(value)).unwrap_or("solid");
        let width = (sample.number("sz").unwrap_or(DEFAULT_BORDER_SIZE) / BORDER_STEP).round().max(1.0);
        out.insert("borderSides".to_owned(), Value::from(sides));
        out.insert("borderStyle".to_owned(), Value::from(style));
        out.insert("borderColor".to_owned(), Value::from(hex_color(sample.attr("color")).unwrap_or_else(|| DEFAULT_BORDER.to_owned())));
        out.insert("borderWidth".to_owned(), number(width));
    }
}
