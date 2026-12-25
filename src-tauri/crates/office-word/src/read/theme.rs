use crate::xml::Element;
use std::collections::HashMap;

const MAX_FONT_NAME: usize = 100;
const FULL: f64 = 255.0;
const OFFICE_COLORS: [(&str, &str); 12] = [
    ("dk1", "000000"), ("lt1", "FFFFFF"), ("dk2", "44546A"), ("lt2", "E7E6E6"), ("accent1", "4472C4"), ("accent2", "ED7D31"),
    ("accent3", "A5A5A5"), ("accent4", "FFC000"), ("accent5", "5B9BD5"), ("accent6", "70AD47"), ("hlink", "0563C1"), ("folHlink", "954F72"),
];

#[derive(Clone, Debug, Default)]
pub struct Theme {
    major: Option<String>,
    minor: Option<String>,
    colors: HashMap<String, [f64; 3]>,
}

pub fn safe_font(name: &str) -> Option<String> {
    let allowed = |letter: char| letter.is_alphanumeric() || is_mark(letter) || " ._+-".contains(letter) || letter.is_whitespace();
    let kept: String = name.chars().filter(|letter| allowed(*letter)).collect();
    let name: String = kept.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_FONT_NAME).collect();
    (!name.is_empty()).then_some(name)
}

fn is_mark(letter: char) -> bool {
    matches!(letter, '\u{300}'..='\u{36f}' | '\u{1ab0}'..='\u{1aff}' | '\u{20d0}'..='\u{20ff}')
}

pub fn channels(hex: &str) -> Option<[f64; 3]> {
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok().map(f64::from);
    Some([part(0)?, part(2)?, part(4)?])
}

fn scheme_key(name: &str) -> &str {
    match name {
        "background1" | "light1" | "bg1" => "lt1",
        "text1" | "dark1" | "tx1" => "dk1",
        "background2" | "light2" | "bg2" => "lt2",
        "text2" | "dark2" | "tx2" => "dk2",
        "hyperlink" => "hlink",
        "followedHyperlink" => "folHlink",
        name => name,
    }
}

impl Theme {
    pub fn read(root: &Element) -> Self {
        let latin = |kind: &str| root.find(kind)?.child("latin")?.get("typeface").and_then(safe_font);
        let mut colors = HashMap::new();
        for entry in root.find("clrScheme").into_iter().flat_map(Element::elements) {
            let value = entry.elements().next().and_then(|color| color.get("lastClr").or_else(|| color.get("val")));
            if let Some(value) = value.and_then(channels) {
                colors.insert(entry.local().to_owned(), value);
            }
        }
        Self { major: latin("majorFont"), minor: latin("minorFont"), colors }
    }

    pub fn scheme(&self, name: &str) -> Option<[f64; 3]> {
        let key = scheme_key(name);
        self.colors.get(key).copied().or_else(|| OFFICE_COLORS.iter().find(|entry| entry.0 == key).and_then(|entry| channels(entry.1)))
    }

    pub fn font(&self, kind: &str) -> Option<&str> {
        let name = if kind.to_ascii_lowercase().starts_with("major") { &self.major } else { &self.minor };
        name.as_deref()
    }

    pub fn color(&self, element: &Element) -> Option<String> {
        let base = self.colors.get(scheme_key(element.attr("themeColor").or_else(|| element.attr("themeFill"))?))?;
        let share = |tint: &str, fill: &str| element.attr(tint).or_else(|| element.attr(fill)).and_then(|hex| u8::from_str_radix(hex, 16).ok()).map(|value| f64::from(value) / FULL);
        let (tint, shade) = (share("themeTint", "themeFillTint"), share("themeShade", "themeFillShade"));
        let mixed = base.map(|channel| {
            let lighter = tint.map_or(channel, |tint| channel * tint + FULL * (1.0 - tint));
            shade.map_or(lighter, |shade| lighter * shade).round() as u8
        });
        Some(format!("#{:02x}{:02x}{:02x}", mixed[0], mixed[1], mixed[2]))
    }
}
