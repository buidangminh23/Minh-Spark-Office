use crate::json::number;
use crate::xml::Element;
use serde_json::{json, Value as Json};

pub const DEFAULT_THEME: [&str; 12] = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"];
const THEME_SLOTS: [&str; 12] = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const INDEXED: [&str; 66] = [
    "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "800000",
    "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF",
    "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00",
    "FFCC00", "FF9900", "FF6600", "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333", "000000", "FFFFFF",
];
const SYSTEM_FOREGROUND: usize = 64;

pub struct Theme(Vec<String>);

impl Default for Theme {
    fn default() -> Self {
        Self(DEFAULT_THEME.map(str::to_owned).to_vec())
    }
}

fn is_hex(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

impl Theme {
    pub fn read(scheme: Option<&Element>) -> Self {
        let slot = |(index, slot): (usize, &&str)| {
            let entry = scheme.and_then(|scheme| scheme.child(slot));
            let fixed = entry.and_then(|entry| entry.child("srgbClr")).and_then(|color| color.get("val"));
            let color = fixed.or_else(|| entry?.child("sysClr")?.get("lastClr")).filter(|color| color.len() == 6 && is_hex(color));
            color.map_or_else(|| DEFAULT_THEME[index].to_owned(), str::to_uppercase)
        };
        Self(THEME_SLOTS.iter().enumerate().map(slot).collect())
    }

    pub fn colors(&self) -> &[String] {
        &self.0
    }

    pub fn css(&self, color: Option<&Element>) -> Option<String> {
        let color = color?;
        if let Some(text) = color.get("rgb").filter(|text| !text.is_empty()) {
            let hex = text.trim().trim_start_matches('#');
            return match hex.len() {
                8 if is_hex(hex) => Some(format!("#{}", hex[2..].to_uppercase())),
                6 if is_hex(hex) => Some(format!("#{}", hex.to_uppercase())),
                _ => None,
            };
        }
        if let Some(slot) = color.index("theme") {
            let base = self.0.get(slot).map_or("000000", String::as_str);
            return Some(format!("#{}", tinted(base, color.number("tint").unwrap_or_default())));
        }
        color.index("indexed").and_then(|index| INDEXED.get(index)).map(|hex| format!("#{hex}"))
    }

    pub fn fill_css(&self, color: Option<&Element>) -> Option<String> {
        let is_system = color.is_some_and(|color| color.get("rgb").is_none() && color.get("theme").is_none() && color.index("indexed").is_some_and(|index| index >= SYSTEM_FOREGROUND));
        if is_system { None } else { self.css(color) }
    }
}

pub fn model(color: Option<&Element>) -> Option<Json> {
    let color = color?;
    if let Some(argb) = color.get("rgb").filter(|text| !text.is_empty()) {
        return Some(json!({ "argb": argb }));
    }
    if let Some(slot) = color.index("theme") {
        let tint = color.number("tint").map(number);
        return Some(tint.map_or_else(|| json!({ "theme": slot }), |tint| json!({ "theme": slot, "tint": tint })));
    }
    color.index("indexed").map(|index| json!({ "indexed": index }))
}

fn tinted(hex: &str, tint: f64) -> String {
    if tint == 0.0 {
        return hex.to_owned();
    }
    let channel = |at: usize| f64::from(u8::from_str_radix(&hex[at..at + 2], 16).unwrap_or_default()) / 255.0;
    let (red, green, blue) = (channel(0), channel(2), channel(4));
    let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
    let delta = max - min;
    let lightness = (max + min) / 2.0;
    let saturation = if delta == 0.0 { 0.0 } else { delta / (1.0 - (2.0 * lightness - 1.0).abs()) };
    let hue = if delta == 0.0 {
        0.0
    } else if max == red {
        ((green - blue) / delta + 6.0) % 6.0
    } else if max == green {
        (blue - red) / delta + 2.0
    } else {
        (red - green) / delta + 4.0
    };
    let lightness = if tint < 0.0 { lightness * (1.0 + tint) } else { lightness * (1.0 - tint) + tint };
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let second = chroma * (1.0 - ((hue % 2.0) - 1.0).abs());
    let base = lightness - chroma / 2.0;
    let mixed = match hue.floor() as u32 % 6 {
        0 => [chroma, second, 0.0],
        1 => [second, chroma, 0.0],
        2 => [0.0, chroma, second],
        3 => [0.0, second, chroma],
        4 => [second, 0.0, chroma],
        _ => [chroma, 0.0, second],
    };
    mixed.iter().map(|channel| format!("{:02X}", ((channel + base) * 255.0 + 0.5).floor().clamp(0.0, 255.0) as u8)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_colors_follow_the_tint_of_excel() {
        assert_eq!(tinted("4472C4", 0.0), "4472C4");
        assert_eq!(tinted("FFFFFF", -0.15), "D9D9D9");
        assert_eq!(tinted("4472C4", 0.8), "DAE3F3");
    }
}
