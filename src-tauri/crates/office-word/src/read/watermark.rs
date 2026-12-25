use crate::error::WordError;
use crate::json::Attrs;
use crate::package::Package;
use crate::relations::Relations;
use crate::units::number;
use crate::xml::{parse_number, Element};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};

pub const TEXT_ID: &str = "PowerPlusWaterMarkObject";
pub const IMAGE_ID: &str = "WordPictureWatermark";
const FIXED_UNIT: f64 = 65536.0;
const PT_PER_PX: f64 = 0.75;
const DEFAULT_SIZE: f64 = 64.0;
const PLAIN_COLOR: &str = "#c0c0c0";
const COLORS: [(&str, &str); 16] = [
    ("aqua", "#00ffff"), ("black", "#000000"), ("blue", "#0000ff"), ("fuchsia", "#ff00ff"), ("gray", "#808080"), ("green", "#008000"), ("lime", "#00ff00"), ("maroon", "#800000"),
    ("navy", "#000080"), ("olive", "#808000"), ("purple", "#800080"), ("red", "#ff0000"), ("silver", "#c0c0c0"), ("teal", "#008080"), ("white", "#ffffff"), ("yellow", "#ffff00"),
];

fn entry<'a>(style: &'a str, name: &str) -> Option<&'a str> {
    style.split(';').filter_map(|entry| entry.split_once(':')).find(|entry| entry.0.trim() == name).map(|entry| entry.1.trim())
}

fn layout(style: &str) -> &'static str {
    let turned = entry(style, "rotation").and_then(parse_number).is_some_and(|angle| (angle % 360.0).abs() > 1.0);
    if turned { "diagonal" } else { "horizontal" }
}

fn color(value: &str) -> String {
    let name = value.split_whitespace().next().unwrap_or_default().to_ascii_lowercase();
    let digits = name.strip_prefix('#').unwrap_or(&name);
    let hex = digits.bytes().all(|byte| byte.is_ascii_hexdigit());
    match digits.len() {
        6 if hex => format!("#{digits}"),
        3 if hex && name.starts_with('#') => digits.chars().fold("#".to_owned(), |out, digit| format!("{out}{digit}{digit}")),
        _ => COLORS.iter().find(|entry| entry.0 == name).map_or(PLAIN_COLOR, |entry| entry.1).to_owned(),
    }
}

fn fraction(value: Option<&str>, fallback: f64) -> f64 {
    let Some(value) = value else { return fallback };
    let scaled = |suffix: char, scale: f64| value.strip_suffix(suffix).and_then(parse_number).map(|own| own / scale);
    scaled('f', FIXED_UNIT).or_else(|| scaled('%', 100.0)).or_else(|| parse_number(value)).unwrap_or(fallback)
}

fn clamped(opacity: f64) -> Value {
    number(opacity.clamp(0.02, 1.0))
}

fn text_mark(shape: &Element, page: &mut Attrs) -> bool {
    let path = shape.child("textpath");
    let text = path.and_then(|path| path.get("string")).unwrap_or_default().trim();
    if text.is_empty() {
        return false;
    }
    let style = shape.get("style").unwrap_or_default();
    let fill = shape.child("fill");
    let opacity = fraction(fill.and_then(|fill| fill.get("opacity")), if fill.is_some() { 1.0 } else { 0.5 });
    let font = path.and_then(|path| path.get("style")).and_then(|style| entry(style, "font-family")).map(|font| font.trim_matches(['"', '\'']).to_owned()).filter(|font| !font.is_empty());
    let size = entry(style, "height").and_then(|height| height.strip_suffix("pt")).and_then(parse_number).map_or(DEFAULT_SIZE, |points| (points / PT_PER_PX).round());
    page.insert("watermark".to_owned(), text.into());
    page.insert(
        "watermarkOptions".to_owned(),
        json!({ "kind": "text", "color": color(shape.get("fillcolor").unwrap_or_default()), "opacity": clamped(opacity), "font": font.unwrap_or_else(|| "Arial".to_owned()), "size": number(size.clamp(16.0, 200.0)), "layout": layout(style) }),
    );
    true
}

fn picture_mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        _ => "image/png",
    }
}

pub fn watermark(package: &mut Package<'_>, part: &str, root: &Element, page: &mut Attrs) -> Result<(), WordError> {
    let shapes = root.descendants("shape");
    let named = |id: &str| shapes.iter().find(|shape| shape.get("id").is_some_and(|own| own.contains(id))).copied();
    if named(TEXT_ID).is_some_and(|shape| text_mark(shape, page)) {
        return Ok(());
    }
    let Some(shape) = named(IMAGE_ID) else { return Ok(()) };
    let Some(data) = shape.child("imagedata") else { return Ok(()) };
    let relations = Relations::of(package, part)?;
    let Some(relation) = data.get("r:id").and_then(|id| relations.get(id)).filter(|relation| !relation.external) else { return Ok(()) };
    let path = relations.path(relation);
    let Some(bytes) = package.part(&path)? else { return Ok(()) };
    let image = format!("data:{};base64,{}", picture_mime(&path), STANDARD.encode(bytes));
    page.insert("watermark".to_owned(), "".into());
    page.insert("watermarkOptions".to_owned(), json!({ "kind": "image", "image": image, "opacity": clamped(fraction(data.get("gain"), 0.3)), "layout": layout(shape.get("style").unwrap_or_default()) }));
    Ok(())
}
