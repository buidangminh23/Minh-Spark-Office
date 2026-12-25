use crate::units::decimal;

pub const PREFIX: &str = "data:image/svg+xml;charset=utf-8,";
const UNRESERVED: &[u8] = b"-_.!~*'()";
const PLAIN_WIDTH: f64 = 240.0;
const PLAIN_HEIGHT: f64 = 120.0;
const LABEL_LENGTH: usize = 60;
const LINK_ATTRIBUTE: &str = "data-linked-picture";

pub fn encoded(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || UNRESERVED.contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn decoded(text: &str) -> Option<String> {
    let source = text.as_bytes();
    let mut out = Vec::with_capacity(source.len());
    let mut at = 0;
    while at < source.len() {
        if source[at] == b'%' {
            out.push(u8::from_str_radix(text.get(at + 1..at + 3)?, 16).ok()?);
            at += 3;
        } else {
            out.push(source[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn sized(value: f64, plain: f64) -> f64 {
    let size = value.round();
    if (8.0..=4000.0).contains(&size) { size } else { plain }
}

fn placeholder(source: &str, alt: &str, size: (f64, f64)) -> String {
    let (width, height) = (sized(size.0, PLAIN_WIDTH), sized(size.1, PLAIN_HEIGHT));
    let file = source.split(['?', '#']).next().unwrap_or_default().rsplit('/').next().unwrap_or_default();
    let label = if alt.trim().is_empty() { decoded(file).unwrap_or_else(|| file.to_owned()) } else { alt.trim().to_owned() };
    let label = escaped(&label.chars().take(LABEL_LENGTH).collect::<String>());
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\"><rect x=\"1\" y=\"1\" width=\"{}\" height=\"{}\" fill=\"#f3f5f9\" stroke=\"#9aa3b2\" stroke-dasharray=\"6 4\"/><text x=\"50%\" y=\"50%\" text-anchor=\"middle\" dominant-baseline=\"middle\" font-family=\"Arial, sans-serif\" font-size=\"13\" fill=\"#586071\">{label}</text></svg>",
        decimal(width),
        decimal(height),
        decimal(width - 2.0),
        decimal(height - 2.0)
    )
}

pub fn url(svg: &str) -> String {
    format!("{PREFIX}{}", encoded(svg))
}

pub fn missing(source: &str, alt: &str, size: (f64, f64)) -> String {
    url(&placeholder(source, alt, size))
}

pub fn linked(target: &str, alt: &str, size: (f64, f64)) -> String {
    let svg = placeholder(&target.replace('\\', "/"), alt, size);
    url(&svg.replacen("<svg ", &format!("<svg {LINK_ATTRIBUTE}=\"{}\" ", encoded(target)), 1))
}

pub fn linked_target(source: &str) -> Option<String> {
    let svg = decoded(source.strip_prefix(PREFIX)?)?;
    let target = svg.strip_prefix(&format!("<svg {LINK_ATTRIBUTE}=\""))?.split('"').next()?;
    decoded(target)
}
