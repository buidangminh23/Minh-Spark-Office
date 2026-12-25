use super::theme::{channels, Theme};
use crate::xml::{parse_number, Element};

const FULL: f64 = 255.0;
const WHOLE: f64 = 100_000.0;
const TURN: f64 = 21_600_000.0;
const SOLID: f64 = 0.995;
const PRESETS: [(&str, &str); 26] = [
    ("black", "000000"), ("white", "FFFFFF"), ("red", "FF0000"), ("green", "008000"), ("blue", "0000FF"), ("yellow", "FFFF00"), ("orange", "FFA500"), ("purple", "800080"), ("gray", "808080"),
    ("grey", "808080"), ("silver", "C0C0C0"), ("navy", "000080"), ("teal", "008080"), ("maroon", "800000"), ("olive", "808000"), ("lime", "00FF00"), ("aqua", "00FFFF"), ("cyan", "00FFFF"),
    ("fuchsia", "FF00FF"), ("magenta", "FF00FF"), ("pink", "FFC0CB"), ("gold", "FFD700"), ("brown", "A52A2A"), ("darkRed", "8B0000"), ("darkBlue", "00008B"), ("darkGreen", "006400"),
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Color {
    pub rgb: [f64; 3],
    pub alpha: f64,
}

impl Color {
    pub fn hex(&self) -> String {
        let part = |value: f64| value.round().clamp(0.0, FULL) as u8;
        format!("{:02X}{:02X}{:02X}", part(self.rgb[0]), part(self.rgb[1]), part(self.rgb[2]))
    }

    pub fn is_solid(&self) -> bool {
        self.alpha >= SOLID
    }

    pub fn css(&self) -> String {
        if self.is_solid() {
            return format!("#{}", self.hex());
        }
        let [red, green, blue] = self.rgb.map(|value| value.round().clamp(0.0, FULL) as u8);
        format!("rgba({red}, {green}, {blue}, {})", (self.alpha * 100.0).round() / 100.0)
    }
}

fn to_linear(value: f64) -> f64 {
    let unit = value.clamp(0.0, FULL) / FULL;
    if unit <= 0.04045 { unit / 12.92 } else { ((unit + 0.055) / 1.055).powf(2.4) }
}

fn from_linear(value: f64) -> f64 {
    let unit = value.clamp(0.0, 1.0);
    FULL * if unit <= 0.0031308 { unit * 12.92 } else { 1.055 * unit.powf(1.0 / 2.4) - 0.055 }
}

fn to_hsl(rgb: [f64; 3]) -> [f64; 3] {
    let [red, green, blue] = rgb.map(|value| value / FULL);
    let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
    let light = (max + min) / 2.0;
    let delta = max - min;
    if delta <= 0.0 {
        return [0.0, 0.0, light];
    }
    let sat = if light > 0.5 { delta / (2.0 - max - min) } else { delta / (max + min) };
    let hue = if max == red {
        (green - blue) / delta + if green < blue { 6.0 } else { 0.0 }
    } else if max == green {
        (blue - red) / delta + 2.0
    } else {
        (red - green) / delta + 4.0
    };
    [hue / 6.0, sat, light]
}

fn from_hsl([hue, sat, light]: [f64; 3]) -> [f64; 3] {
    let high = if light < 0.5 { light * (1.0 + sat) } else { light + sat - light * sat };
    let low = 2.0 * light - high;
    let channel = |at: f64| {
        let at = at.rem_euclid(1.0);
        match at {
            at if at < 1.0 / 6.0 => low + (high - low) * 6.0 * at,
            at if at < 0.5 => high,
            at if at < 2.0 / 3.0 => low + (high - low) * (2.0 / 3.0 - at) * 6.0,
            _ => low,
        }
    };
    [channel(hue + 1.0 / 3.0), channel(hue), channel(hue - 1.0 / 3.0)].map(|value| (value * FULL).clamp(0.0, FULL))
}

fn shifted(rgb: [f64; 3], part: usize, kind: &str, amount: f64) -> [f64; 3] {
    let mut hsl = to_hsl(rgb);
    hsl[part] = match kind {
        "Mod" => hsl[part] * amount,
        "Off" => hsl[part] + amount,
        _ => amount,
    };
    hsl[1] = hsl[1].max(0.0);
    hsl[2] = hsl[2].clamp(0.0, 1.0);
    from_hsl(hsl)
}

fn modified(rgb: [f64; 3], modifier: &Element) -> [f64; 3] {
    let raw = modifier.get("val").and_then(parse_number).unwrap_or(WHOLE);
    let amount = raw / WHOLE;
    match modifier.local() {
        "tint" => rgb.map(|value| from_linear(to_linear(value) * amount + 1.0 - amount)),
        "shade" => rgb.map(|value| from_linear(to_linear(value) * amount)),
        "inv" => rgb.map(|value| from_linear(1.0 - to_linear(value))),
        "gray" => [rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11; 3],
        "hueOff" => shifted(rgb, 0, "Off", raw / TURN),
        "hueMod" => shifted(rgb, 0, "Mod", amount),
        "satMod" => shifted(rgb, 1, "Mod", amount),
        "satOff" => shifted(rgb, 1, "Off", amount),
        "lumMod" => shifted(rgb, 2, "Mod", amount),
        "lumOff" => shifted(rgb, 2, "Off", amount),
        _ => rgb,
    }
}

fn base(node: &Element, theme: &Theme) -> Option<[f64; 3]> {
    let value = node.get("val").unwrap_or_default();
    match node.local() {
        "srgbClr" => channels(value),
        "sysClr" => channels(node.get("lastClr").unwrap_or(if value == "window" { "FFFFFF" } else { "000000" })),
        "prstClr" => PRESETS.iter().find(|entry| entry.0 == value).and_then(|entry| channels(entry.1)).or(Some([0.0; 3])),
        "schemeClr" => theme.scheme(value),
        "scrgbClr" => Some(["r", "g", "b"].map(|name| from_linear(node.get(name).and_then(parse_number).unwrap_or(0.0) / WHOLE))),
        _ => None,
    }
}

pub fn color_node(node: &Element, theme: &Theme) -> Option<Color> {
    let mut color = Color { rgb: base(node, theme)?, alpha: 1.0 };
    for modifier in node.elements() {
        let amount = modifier.get("val").and_then(parse_number).unwrap_or(WHOLE) / WHOLE;
        match modifier.local() {
            "alpha" => color.alpha = amount.clamp(0.0, 1.0),
            "alphaMod" => color.alpha = (color.alpha * amount).clamp(0.0, 1.0),
            "alphaOff" => color.alpha = (color.alpha + amount).clamp(0.0, 1.0),
            _ => color.rgb = modified(color.rgb, modifier),
        }
    }
    Some(color)
}

pub fn color(holder: Option<&Element>, theme: &Theme) -> Option<Color> {
    let node = holder?.elements().find(|element| element.local().ends_with("Clr"))?;
    color_node(node, theme)
}

pub fn fill(holder: Option<&Element>, theme: &Theme) -> Option<Option<Color>> {
    let node = holder?.elements().find(|element| matches!(element.local(), "noFill" | "solidFill" | "gradFill" | "pattFill" | "blipFill"))?;
    match node.local() {
        "solidFill" => color(Some(node), theme).map(Some),
        "gradFill" => color(node.find("gs"), theme).map(Some),
        "pattFill" => color(node.child("fgClr"), theme).map(Some),
        _ => Some(None),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub color: Color,
    pub width: f64,
    pub dash: String,
    pub ends: [bool; 2],
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Paint {
    pub fill: Option<Color>,
    pub stroke: Option<Stroke>,
}

const EMU_PER_PT: f64 = 12_700.0;
const THEME_WIDTHS: [f64; 3] = [0.5, 1.0, 1.5];

fn stroke(shape: Option<&Element>, style: Option<&Element>, theme: &Theme) -> Option<Stroke> {
    let reference = style.and_then(|style| style.child("lnRef"));
    let index = reference.and_then(|reference| reference.get("idx")).and_then(parse_number).unwrap_or(0.0) as usize;
    let line = shape.and_then(|shape| shape.child("ln"));
    let color = match fill(line, theme) {
        Some(own) => own?,
        None => color(reference, theme).filter(|_| index > 0)?,
    };
    let width = line.and_then(|line| line.get("w")).and_then(parse_number).map(|width| width / EMU_PER_PT);
    let end = |name: &str| line.and_then(|line| line.child(name)).and_then(|end| end.get("type")).is_some_and(|kind| kind != "none");
    let dash = line.and_then(|line| line.child("prstDash")).and_then(|dash| dash.get("val")).unwrap_or_default().to_owned();
    Some(Stroke { color, width: width.unwrap_or_else(|| THEME_WIDTHS.get(index.saturating_sub(1)).copied().unwrap_or(1.0)), dash, ends: [end("headEnd"), end("tailEnd")] })
}

pub fn paint(node: &Element, theme: &Theme) -> Paint {
    let (shape, style) = (node.child("spPr"), node.child("style"));
    let reference = style.and_then(|style| style.child("fillRef"));
    let themed = || color(reference, theme).filter(|_| reference.and_then(|own| own.get("idx")).is_some_and(|index| index != "0"));
    Paint { fill: fill(shape, theme).unwrap_or_else(themed), stroke: stroke(shape, style, theme) }
}
