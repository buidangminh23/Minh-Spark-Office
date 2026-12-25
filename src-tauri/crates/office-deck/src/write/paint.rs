use crate::css;
use crate::js::{self, Lookup, Object};

pub const DEFAULT_FILL: &str = "0284C7";
pub const EMU_PER_POINT: f64 = 12_700.0;
const PERCENT: f64 = 100_000.0;
const FULL_TURN: f64 = 360.0;
const ANGLE_UNIT: f64 = 60_000.0;
const DOWNWARDS: f64 = 180.0;
const KEYWORDS: [&str; 6] = ["to", "circle", "ellipse", "closest", "farthest", "at"];
const SIDES: [(&str, f64); 12] = [
    ("top", 0.0),
    ("right", 90.0),
    ("bottom", 180.0),
    ("left", 270.0),
    ("top right", 45.0),
    ("right top", 45.0),
    ("bottom right", 135.0),
    ("right bottom", 135.0),
    ("bottom left", 225.0),
    ("left bottom", 225.0),
    ("top left", 315.0),
    ("left top", 315.0),
];

pub fn emu(points: f64) -> i64 {
    js::round(points * EMU_PER_POINT) as i64
}

pub fn opacity(element: &Object) -> f64 {
    element.float("opacity").unwrap_or(1.0).clamp(0.0, 1.0)
}

pub fn color(hex: &str, alpha: f64) -> String {
    let amount = js::round(alpha.clamp(0.0, 1.0) * PERCENT);
    if amount >= PERCENT {
        return format!("<a:srgbClr val=\"{hex}\"/>");
    }
    format!("<a:srgbClr val=\"{hex}\"><a:alpha val=\"{amount}\"/></a:srgbClr>")
}

pub fn solid(hex: &str, alpha: f64) -> String {
    format!("<a:solidFill>{}</a:solidFill>", color(hex, alpha))
}

pub fn css_solid(text: Option<&str>, opacity: f64) -> Option<String> {
    let text = text?;
    css::parse(text).map(|hex| solid(&hex, css::alpha(text) * opacity))
}

struct Stop {
    hex: String,
    alpha: f64,
    at: Option<f64>,
}

fn arguments(text: &str) -> Vec<&str> {
    let (mut parts, mut depth, mut start) = (Vec::new(), 0, 0);
    for (at, character) in text.char_indices() {
        depth += i32::from(character == '(') - i32::from(character == ')');
        if character == ',' && depth == 0 {
            parts.push(text[start..at].trim());
            start = at + 1;
        }
    }
    parts.push(text[start..].trim());
    parts.retain(|part| !part.is_empty());
    parts
}

fn angle(part: &str) -> Option<f64> {
    if let Some(side) = part.strip_prefix("to ") {
        return SIDES.iter().find(|(name, _)| *name == side.trim()).map(|(_, angle)| *angle);
    }
    let units = [("deg", 1.0), ("turn", FULL_TURN), ("rad", DOWNWARDS / std::f64::consts::PI)];
    let (number, scale) = units.iter().find_map(|(unit, scale)| Some((part.strip_suffix(unit)?, scale)))?;
    number.parse::<f64>().ok().filter(|angle| angle.is_finite()).map(|angle| angle * scale)
}

fn stop(part: &str) -> Option<Stop> {
    let end = part.find(')').map(|end| end + 1).or_else(|| part.find(' ')).unwrap_or(part.len());
    let (name, places) = part.split_at(end);
    let place = places.split_whitespace().next().map(|place| place.strip_suffix('%')?.parse::<f64>().ok().filter(|at| at.is_finite()));
    let at = match place {
        Some(None) => return None,
        Some(at) => at,
        None => None,
    };
    let alpha = if name == "transparent" { 0.0 } else { css::alpha(name) };
    let hex = css::parse(name).or_else(|| (alpha == 0.0).then(|| "FFFFFF".to_owned()))?;
    Some(Stop { hex, alpha, at })
}

fn spread(stops: &mut [Stop]) {
    let last = stops.len() - 1;
    stops[0].at.get_or_insert(0.0);
    stops[last].at.get_or_insert(100.0);
    for index in 1..last {
        if stops[index].at.is_some() {
            continue;
        }
        let next = (index..=last).find(|next| stops[*next].at.is_some()).unwrap_or(last);
        let (before, after) = (stops[index - 1].at.unwrap_or(0.0), stops[next].at.unwrap_or(100.0));
        stops[index].at = Some(before + (after - before) / (next - index + 1) as f64);
    }
}

pub fn gradient(text: Option<&str>, opacity: f64) -> Option<String> {
    let lower = text?.trim().to_lowercase();
    let radial = lower.starts_with("radial-gradient(");
    let inner = lower.strip_prefix(if radial { "radial-gradient(" } else { "linear-gradient(" })?.strip_suffix(')')?;
    let parts = arguments(inner);
    let first = *parts.first()?;
    let turned = if radial { None } else { angle(first) };
    let keyword = KEYWORDS.contains(&first.split([' ', '-']).next().unwrap_or_default());
    let skipped = usize::from(turned.is_some() || keyword);
    let mut stops: Vec<Stop> = parts[skipped..].iter().map(|part| stop(part)).collect::<Option<_>>()?;
    if stops.len() < 2 {
        return None;
    }
    spread(&mut stops);
    let mut floor = 0.0_f64;
    let list: String = stops.iter().map(|stop| {
        floor = floor.max(stop.at.unwrap_or(0.0).clamp(0.0, 100.0));
        format!("<a:gs pos=\"{}\">{}</a:gs>", js::round(floor * 1000.0), color(&stop.hex, stop.alpha * opacity))
    }).collect();
    let shade = if radial {
        "<a:path path=\"circle\"><a:fillToRect l=\"50000\" t=\"50000\" r=\"50000\" b=\"50000\"/></a:path>".to_owned()
    } else {
        let turned = (turned.unwrap_or(DOWNWARDS) - DOWNWARDS / 2.0).rem_euclid(FULL_TURN);
        format!("<a:lin ang=\"{}\" scaled=\"0\"/>", js::round(turned * ANGLE_UNIT))
    };
    Some(format!("<a:gradFill rotWithShape=\"1\"><a:gsLst>{list}</a:gsLst>{shade}</a:gradFill>"))
}

fn css_paint(text: &str, opacity: f64) -> Option<String> {
    css_solid(Some(text), opacity).or_else(|| gradient(Some(text), opacity)).or_else(|| css::average(text).map(|hex| solid(&hex, opacity)))
}

pub fn shape_fill(element: &Object) -> String {
    let opacity = opacity(element);
    let source = match element.text("fillType") {
        Some("none") => None,
        Some("gradient") if element.filled("gradient").is_some() => element.text("gradient"),
        _ => Some(element.text("fill").unwrap_or("#0284C7")),
    };
    source.and_then(|source| css_paint(source, opacity)).unwrap_or_else(|| "<a:noFill/>".to_owned())
}

pub fn background_fill(background: Option<&Object>) -> String {
    let value = background.and_then(|background| background.filled("value")).unwrap_or("#FFFFFF");
    css_paint(value, 1.0).unwrap_or_else(|| solid("FFFFFF", 1.0))
}

#[derive(Default)]
pub struct Stroke {
    pub paint: String,
    pub width: f64,
    pub dash: Option<&'static str>,
    pub head: bool,
    pub tail: bool,
}

pub fn dash(element: &Object) -> Option<&'static str> {
    match element.text("borderStyle") {
        Some("dashed") => Some("dash"),
        Some("dotted") => Some("sysDot"),
        _ => None,
    }
}

impl Stroke {
    pub fn of(element: &Object) -> Option<Self> {
        let width = element.float("strokeWidth");
        let paint = css_solid(element.text("stroke"), opacity(element)).filter(|_| width != Some(0.0))?;
        Some(Self { paint, width: width.unwrap_or(1.0), dash: dash(element), ..Self::default() })
    }

    pub fn plain(hex: &str, width: f64) -> Self {
        Self { paint: solid(hex, 1.0), width, ..Self::default() }
    }

    pub fn xml(&self) -> String {
        const WIDEST: f64 = 1584.0;
        let dash = self.dash.map(|dash| format!("<a:prstDash val=\"{dash}\"/>")).unwrap_or_default();
        let head = if self.head { "<a:headEnd type=\"triangle\"/>" } else { "" };
        let tail = if self.tail { "<a:tailEnd type=\"triangle\"/>" } else { "" };
        format!("<a:ln w=\"{}\">{}{dash}{head}{tail}</a:ln>", emu(self.width.clamp(0.0, WIDEST)), self.paint)
    }
}

pub fn line(stroke: Option<&Stroke>) -> String {
    stroke.map_or_else(|| "<a:ln><a:noFill/></a:ln>".to_owned(), Stroke::xml)
}

pub fn shadow(element: &Object) -> String {
    const BLUR: f64 = 12.0;
    const DROP: f64 = 6.0;
    const STRENGTH: f64 = 0.3;
    if !element.flag("shapeShadow") {
        return String::new();
    }
    let source = element.text("shadowColor").unwrap_or("#000000");
    let alpha = css::alpha(source);
    let strength = if alpha < 1.0 { alpha } else { STRENGTH };
    let paint = color(&css::parse(source).unwrap_or_else(|| "000000".to_owned()), strength * opacity(element));
    let (across, down) = (element.float("shadowOffsetX").unwrap_or(0.0), element.float("shadowOffsetY").unwrap_or(DROP));
    let turned = down.atan2(across).to_degrees().rem_euclid(FULL_TURN);
    let blur = emu(element.float("shadowBlur").unwrap_or(BLUR).max(0.0));
    format!("<a:effectLst><a:outerShdw blurRad=\"{blur}\" dist=\"{}\" dir=\"{}\" algn=\"ctr\" rotWithShape=\"0\">{paint}</a:outerShdw></a:effectLst>", emu(across.hypot(down)), js::round(turned * ANGLE_UNIT))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn css_gradients_become_stops() {
        let xml = gradient(Some("linear-gradient(135deg, #FF0000 0%, rgba(0, 0, 255, 0.5), #00FF00 100%)"), 1.0).expect("gradient");
        assert!(xml.contains("<a:gs pos=\"50000\"><a:srgbClr val=\"0000FF\"><a:alpha val=\"50000\"/></a:srgbClr></a:gs>") && xml.contains("ang=\"2700000\""), "{xml}");
        assert!(gradient(Some("radial-gradient(circle at center, #fff, #000)"), 1.0).expect("radial").contains("path=\"circle\""));
        assert!(gradient(Some("linear-gradient(to right, red, nothing)"), 1.0).is_none());
        assert!(gradient(Some("#123456"), 1.0).is_none());
    }

    #[test]
    fn fills_and_shadows_use_the_opacity() {
        let element = json!({"fill": "#112233", "opacity": 0.5, "shapeShadow": true, "shadowOffsetX": 3, "shadowOffsetY": 0});
        let element = element.as_object().expect("object");
        assert_eq!(shape_fill(element), solid("112233", 0.5));
        assert!(shadow(element).contains("dist=\"38100\" dir=\"0\""));
        assert_eq!(shape_fill(json!({"fillType": "none"}).as_object().expect("object")), "<a:noFill/>");
    }
}
