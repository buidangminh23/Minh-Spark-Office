use crate::color::{from_hex, hex, Rgb};
use crate::js;

const BASIC: [(&str, &str); 10] = [
    ("black", "000000"),
    ("white", "FFFFFF"),
    ("red", "FF0000"),
    ("green", "008000"),
    ("blue", "0000FF"),
    ("yellow", "FFFF00"),
    ("gray", "808080"),
    ("grey", "808080"),
    ("orange", "FFA500"),
    ("purple", "800080"),
];

pub fn parse(text: &str) -> Option<String> {
    let value = text.trim().to_lowercase();
    if let Some(digits) = value.strip_prefix('#') {
        return parse_hex(digits);
    }
    if value.starts_with("rgb") {
        return parse_rgb(&value);
    }
    BASIC.iter().find(|(name, _)| *name == value).map(|(_, value)| (*value).to_owned())
}

fn parse_hex(digits: &str) -> Option<String> {
    if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let shown = match digits.len() {
        4 if digits.ends_with('0') => return None,
        3 | 4 => digits[..3].chars().flat_map(|character| [character, character]).collect(),
        8 if digits.ends_with("00") => return None,
        6 | 8 => digits[..6].to_owned(),
        _ => return None,
    };
    Some(shown.to_uppercase())
}

fn channels(value: &str) -> Vec<(f64, bool)> {
    let Some((_, inner)) = value.split_once('(') else { return Vec::new() };
    let inner = inner.split(')').next().unwrap_or_default();
    inner
        .split([',', '/', ' '])
        .filter(|part| !part.is_empty())
        .filter_map(|part| Some((js::parse_float(part)?, part.ends_with('%'))))
        .collect()
}

fn parse_rgb(value: &str) -> Option<String> {
    let parts = channels(value);
    if parts.len() < 3 || parts.get(3).is_some_and(|(alpha, _)| *alpha <= 0.0) {
        return None;
    }
    let rgb: Rgb = [0, 1, 2].map(|index| {
        let (amount, percent) = parts[index];
        if percent { amount / 100.0 * 255.0 } else { amount }
    });
    Some(hex(rgb))
}

pub fn alpha(text: &str) -> f64 {
    let value = text.trim().to_lowercase();
    if let Some(digits) = value.strip_prefix('#').filter(|digits| digits.len() == 8) {
        return digits.get(6..).and_then(|part| u8::from_str_radix(part, 16).ok()).map_or(1.0, |part| f64::from(part) / 255.0);
    }
    if !value.starts_with("rgb") {
        return 1.0;
    }
    channels(&value).get(3).map_or(1.0, |(amount, percent)| (if *percent { amount / 100.0 } else { *amount }).min(1.0))
}

pub fn colors_in(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(['#', 'r']) {
        rest = &rest[start..];
        let length = color_length(rest);
        found.extend((length > 1).then(|| &rest[..length]));
        rest = &rest[length.max(1)..];
    }
    found
}

fn color_length(text: &str) -> usize {
    if let Some(digits) = text.strip_prefix('#') {
        return 1 + digits.bytes().take_while(u8::is_ascii_hexdigit).count();
    }
    if text.starts_with("rgb(") || text.starts_with("rgba(") {
        return text.find(')').map_or(0, |end| end + 1);
    }
    0
}

pub fn average(gradient: &str) -> Option<String> {
    let colors: Vec<Rgb> = colors_in(gradient).into_iter().filter_map(parse).filter_map(|value| from_hex(&value)).collect();
    if colors.is_empty() {
        return None;
    }
    let count = colors.len() as f64;
    Some(hex([0, 1, 2].map(|index| colors.iter().map(|color| color[index]).sum::<f64>() / count)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_colours() {
        assert_eq!(parse("#abc").as_deref(), Some("AABBCC"));
        assert_eq!(parse("rgba(10, 20, 30, 0.5)").as_deref(), Some("0A141E"));
        assert_eq!(alpha("rgba(10, 20, 30, 0.5)"), 0.5);
        assert_eq!(alpha("#11223380"), 128.0 / 255.0);
        assert_eq!(parse("rgba(1,2,3,0)"), None);
        assert_eq!(parse("transparent"), None);
        assert_eq!(average("linear-gradient(90deg, #000000 0%, rgb(255, 255, 255) 100%)").as_deref(), Some("808080"));
    }
}
