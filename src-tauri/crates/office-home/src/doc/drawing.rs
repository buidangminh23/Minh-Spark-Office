use serde_json::Value;
use std::fmt::Write;

const SHAPES: &str = include_str!("shapes.tsv");
const LEADING: f32 = 16.0;
const MIDDLE: f32 = 50.0;
const USUAL_INK: &str = "#1f2430";

pub(super) struct Shape {
    pub id: &'static str,
    pub label: &'static str,
    pub group: &'static str,
    svg: &'static str,
}

pub(super) fn shapes() -> impl Iterator<Item = Shape> {
    SHAPES.lines().filter_map(|line| {
        let mut parts = line.split('\t');
        Some(Shape { id: parts.next()?, label: parts.next()?, group: parts.next()?, svg: parts.next()? })
    })
}

pub(super) fn escaped(text: &str) -> String {
    let mut safe = String::with_capacity(text.len());
    for letter in text.chars().filter(|letter| !letter.is_control()) {
        match letter {
            '&' => safe.push_str("&amp;"),
            '<' => safe.push_str("&lt;"),
            '>' => safe.push_str("&gt;"),
            '"' => safe.push_str("&quot;"),
            _ => safe.push(letter),
        }
    }
    safe
}

pub(super) fn data_url(svg: &str) -> String {
    let mut url = String::from("data:image/svg+xml;charset=utf-8,");
    for byte in svg.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            url.push(char::from(byte));
        } else {
            write!(url, "%{byte:02X}").unwrap_or_default();
        }
    }
    url
}

pub(super) fn shape_source(spec: &Value) -> Option<String> {
    let word = |key: &str| spec[key].as_str().unwrap_or_default();
    let shape = shapes().find(|shape| shape.id == word("id")).or_else(|| shapes().next())?;
    let drawn = shape.svg.replace("{fill}", &escaped(word("fill"))).replace("{stroke}", &escaped(word("stroke")));
    let lines: Vec<&str> = word("text").lines().filter(|line| !line.trim().is_empty()).collect();
    let mut label = String::new();
    if !lines.is_empty() {
        let ink = spec["textColor"].as_str().unwrap_or(USUAL_INK);
        let start = MIDDLE - (lines.len() - 1) as f32 * LEADING / 2.0;
        let rows: String = lines.iter().enumerate().map(|(index, line)| format!(r#"<tspan x="60" y="{}">{}</tspan>"#, start + index as f32 * LEADING, escaped(line))).collect();
        label = format!(r#"<text x="60" text-anchor="middle" dominant-baseline="central" font-family="Arial, sans-serif" font-size="13" fill="{}">{rows}</text>"#, escaped(ink));
    }
    Some(data_url(&format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="240" height="200" viewBox="0 0 120 100">{drawn}{label}</svg>"#)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_shape_of_the_web_editor_is_known() {
        assert_eq!(shapes().count(), 160);
        let ids: std::collections::HashSet<_> = shapes().map(|shape| shape.id).collect();
        assert_eq!(ids.len(), 160);
    }

    #[test]
    fn words_in_a_shape_cannot_break_out_of_it() {
        let source = shape_source(&json!({"id": "star", "fill": "\"/><a", "stroke": "#000", "text": "A < B & \"C\"\nhai"})).unwrap();
        assert!(source.contains("A%20%26lt%3B%20B%20%26amp%3B%20%26quot%3BC%26quot%3B") && !source.contains("%22%2F%3E%3Ca"));
    }
}
