use super::page::Page;
use super::paint::{self, Stroke, DEFAULT_FILL};
use super::place::Place;
use super::text::{self, Body, SHAPE_DEFAULTS, TEXT_DEFAULTS};
use crate::css;
use crate::geometry;
use crate::js::{self, Lookup, Object};
use crate::shape_names;
use crate::xml::escape_attribute;
use serde_json::Value;

const PATH_UNIT: f64 = 1000.0;
const PATH_NODES: [(char, &str, usize); 4] = [('M', "moveTo", 1), ('L', "lnTo", 1), ('C', "cubicBezTo", 3), ('Q', "quadBezTo", 2)];

pub struct Drawn {
    pub xml: String,
    pub bounds: [f64; 4],
    pub groupable: bool,
}

#[derive(Default)]
pub struct Shape {
    pub identity: String,
    pub text_box: bool,
    pub placeholder: &'static str,
    pub geometry: String,
    pub fill: String,
    pub line: String,
    pub effects: String,
    pub body: Body,
}

pub fn preset(name: &str) -> String {
    format!("<a:prstGeom prst=\"{name}\"><a:avLst/></a:prstGeom>")
}

pub fn rounded(place: &Place, radius: f64) -> String {
    let side = place.w.min(place.h).max(1.0);
    let share = js::round((radius / side).min(0.5) * 100_000.0);
    format!("<a:prstGeom prst=\"roundRect\"><a:avLst><a:gd name=\"adj\" fmla=\"val {share}\"/></a:avLst></a:prstGeom>")
}

impl Shape {
    pub fn xml(&self, place: &Place) -> String {
        let locks = if self.placeholder.is_empty() { "" } else { "<a:spLocks noGrp=\"1\"/>" };
        let kind = if self.text_box { " txBox=\"1\"" } else { "" };
        let own = format!(
            "<p:nvSpPr>{}<p:cNvSpPr{kind}>{locks}</p:cNvSpPr><p:nvPr>{}</p:nvPr></p:nvSpPr><p:spPr>{}{}{}{}{}</p:spPr>",
            self.identity,
            self.placeholder,
            place.xfrm("a:xfrm"),
            self.geometry,
            self.fill,
            self.line,
            self.effects
        );
        let shape = |body: &str| format!("<p:sp>{own}{body}</p:sp>");
        text::with_math(shape(&self.body.plain), self.body.math.as_deref().map(shape))
    }

    pub fn drawn(&self, place: &Place) -> Drawn {
        Drawn { xml: self.xml(place), bounds: place.bounds(), groupable: true }
    }
}

fn adjustments(geometry: &Object) -> String {
    let usable = |name: &str| !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    let guides = geometry.part("adjust").into_iter().flatten().filter(|(name, _)| usable(name));
    guides.filter_map(|(name, value)| Some(format!("<a:gd name=\"{name}\" fmla=\"val {}\"/>", js::round(value.as_f64()?)))).collect()
}

fn exponent(text: &str) -> usize {
    let Some(power) = text.strip_prefix('e') else { return 0 };
    let sign = usize::from(power.starts_with('-'));
    match power[sign..].bytes().take_while(u8::is_ascii_digit).count() {
        0 => 0,
        digits => 1 + sign + digits,
    }
}

fn numbers(text: &str) -> Vec<f64> {
    let (mut found, mut rest) = (Vec::new(), text);
    while let Some(at) = rest.find(|character: char| character.is_ascii_digit() || matches!(character, '-' | '.')) {
        rest = &rest[at..];
        let sign = usize::from(rest.starts_with('-'));
        let whole = rest[sign..].bytes().take_while(u8::is_ascii_digit).count();
        let after = &rest[sign + whole..];
        let fraction = if after.starts_with('.') { 1 + after[1..].bytes().take_while(u8::is_ascii_digit).count() } else { 0 };
        let mantissa = (sign + whole + fraction).max(1);
        let length = mantissa + exponent(&rest[mantissa..]);
        found.extend(rest[..length].parse::<f64>().ok().filter(|value| value.is_finite()));
        rest = &rest[length..];
    }
    found
}

fn path_nodes(d: &str, point: &dyn Fn(f64, f64) -> [f64; 2]) -> String {
    let (mut xml, mut rest) = (String::new(), d);
    while let Some(at) = rest.find(|character: char| matches!(character, 'M' | 'L' | 'C' | 'Q' | 'Z')) {
        let code = rest[at..].chars().next().unwrap_or('Z');
        let body = &rest[at + 1..];
        let end = body.find(|character: char| character.is_ascii_alphabetic() && character != 'e').unwrap_or(body.len());
        rest = &body[end..];
        let Some((_, tag, count)) = PATH_NODES.iter().find(|(name, _, _)| *name == code) else {
            xml += "<a:close/>";
            continue;
        };
        let pairs: Vec<String> = numbers(&body[..end]).chunks_exact(2).map(|pair| point(pair[0], pair[1])).map(|[x, y]| format!("<a:pt x=\"{}\" y=\"{}\"/>", js::round(x), js::round(y))).collect();
        xml += &pairs.chunks_exact(*count).map(|points| format!("<a:{tag}>{}</a:{tag}>", points.concat())).collect::<String>();
    }
    xml
}

pub fn custom_geometry(paths: &str) -> String {
    format!("<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l=\"l\" t=\"t\" r=\"r\" b=\"b\"/><a:pathLst>{paths}</a:pathLst></a:custGeom>")
}

fn one_path(d: &str, attributes: &str) -> String {
    let side = 100.0 * PATH_UNIT;
    format!("<a:path w=\"{side}\" h=\"{side}\"{attributes}>{}</a:path>", path_nodes(d, &|x, y| [x * PATH_UNIT, y * PATH_UNIT]))
}

fn stored_geometry(geometry: &Object) -> String {
    if let Some(name) = geometry.filled("prst") {
        return format!("<a:prstGeom prst=\"{}\"><a:avLst>{}</a:avLst></a:prstGeom>", escape_attribute(name), adjustments(geometry));
    }
    let paths = geometry.list("paths").iter().filter(|path| path.text("tone") != Some("stroke"));
    custom_geometry(&paths.map(|path| {
        let tone = path.filled("tone").map(|tone| format!(" fill=\"{}\"", escape_attribute(tone))).unwrap_or_default();
        let outline = if path.get("outline") == Some(&Value::Bool(false)) { " stroke=\"0\"" } else { "" };
        one_path(path.text("d").unwrap_or_default(), &format!("{tone}{outline}"))
    }).collect::<String>())
}

fn active_geometry(element: &Object) -> Option<&Object> {
    let geometry = element.part("geometry").filter(|geometry| !geometry.list("paths").is_empty())?;
    let known = geometry.filled("prst").is_none_or(geometry::has_preset);
    (known && geometry.text("shapeType") == element.text("shapeType")).then_some(geometry)
}

fn shape_line(element: &Object, name: &str) -> Option<Stroke> {
    let source = ["stroke", "fill"].iter().find_map(|key| css::parse(element.text(key)?)).unwrap_or_else(|| DEFAULT_FILL.to_owned());
    let width = element.float("strokeWidth").filter(|width| *width > 0.0).unwrap_or(2.0);
    let arrow = name != "line";
    Some(Stroke { paint: paint::solid(&source, paint::opacity(element)), width, dash: paint::dash(element), head: name.contains("double"), tail: arrow })
}

impl<'a> Page<'a> {
    pub fn text_box(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        if self.shown_text(element).is_empty() {
            return None;
        }
        let shape = Shape {
            identity: self.identity(element, None),
            text_box: true,
            geometry: preset("rect"),
            fill: "<a:noFill/>".to_owned(),
            body: self.rich_text(element, &TEXT_DEFAULTS, Some(text::insets(element))),
            ..Shape::default()
        };
        Some(shape.drawn(&Place { flip_h: false, flip_v: false, ..place }))
    }

    pub fn shape(&mut self, element: &'a Object, place: Place) -> Drawn {
        let name = element.text("shapeType").unwrap_or("rect");
        let geometry = active_geometry(element);
        if geometry.is_none() && name != "custom" && shape_names::is_line(name) {
            let level = Place { y: place.y + place.h / 2.0, h: 0.0, flip_h: false, flip_v: false, ..place };
            let shape = Shape { identity: self.identity(element, None), geometry: preset("line"), line: paint::line(shape_line(element, name).as_ref()), ..Shape::default() };
            return shape.drawn(&level);
        }
        let mut stroke = Stroke::of(element);
        if let (Some(stroke), Some(arrows)) = (stroke.as_mut(), geometry.and_then(|geometry| geometry.part("arrows"))) {
            (stroke.head, stroke.tail) = (arrows.flag("head"), arrows.flag("tail"));
        }
        let outline = match (geometry, element.filled("customPath").filter(|_| name == "custom")) {
            (Some(geometry), _) => stored_geometry(geometry),
            (None, Some(path)) => custom_geometry(&one_path(path, "")),
            _ => preset(shape_names::preset_of(name)),
        };
        let body = if self.shown_text(element).is_empty() { Body::default() } else { self.rich_text(element, &SHAPE_DEFAULTS, None) };
        let shape = Shape {
            identity: self.identity(element, None),
            geometry: outline,
            fill: paint::shape_fill(element),
            line: paint::line(stroke.as_ref()),
            effects: paint::shadow(element),
            body,
            ..Shape::default()
        };
        shape.drawn(&place)
    }

    pub fn ink(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        const THINNEST: f64 = 3.0;
        let points: Vec<f64> = element.list("inkPoints").iter().filter_map(Value::as_f64).collect();
        if points.len() < 4 {
            return None;
        }
        let d: String = points.chunks_exact(2).enumerate().map(|(index, pair)| format!("{}{} {}", if index == 0 { 'M' } else { 'L' }, js::text_of(pair[0]), js::text_of(pair[1]))).collect();
        let color = element.text("inkColor").and_then(css::parse).unwrap_or_else(|| "000000".to_owned());
        let width = element.float("inkWidth").filter(|width| *width > 0.0).unwrap_or(THINNEST);
        let shape = Shape {
            identity: self.identity(element, None),
            geometry: custom_geometry(&one_path(&d, " fill=\"none\"")),
            fill: "<a:noFill/>".to_owned(),
            line: Stroke { paint: paint::solid(&color, paint::opacity(element)), width, ..Stroke::default() }.xml(),
            ..Shape::default()
        };
        Some(shape.drawn(&place))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_become_drawing_commands() {
        let xml = one_path("M0 0L100,50.5C1 2 3 4 5 6Z", "");
        assert!(xml.contains("<a:lnTo><a:pt x=\"100000\" y=\"50500\"/></a:lnTo><a:cubicBezTo><a:pt x=\"1000\" y=\"2000\"/>") && xml.ends_with("<a:close/></a:path>"), "{xml}");
        assert_eq!(numbers("1-2.5 .5,- 2e-1"), [1.0, -2.5, 0.5, 0.2]);
    }
}
