use super::drawing::{data_url, escaped};
use serde_json::Value;

pub(super) struct Preset {
    pub id: &'static str,
    pub label: &'static str,
    fill: &'static [&'static str],
    stroke: Option<(&'static str, f32)>,
    look: Look,
}

#[derive(Clone, Copy, PartialEq)]
enum Look {
    Plain,
    Shadow(&'static str),
    Glow(&'static str),
    Raised(&'static str),
    Mirrored,
}

const fn preset(id: &'static str, label: &'static str, fill: &'static [&'static str], stroke: Option<(&'static str, f32)>, look: Look) -> Preset {
    Preset { id, label, fill, stroke, look }
}

pub(super) const PRESETS: [Preset; 12] = [
    preset("plain", "Đen đơn", &["#1f2430"], None, Look::Plain),
    preset("blue-grad", "Xanh chuyển màu", &["#5b8def", "#1e3a8a"], None, Look::Plain),
    preset("fire", "Lửa", &["#fbbf24", "#dc2626"], None, Look::Plain),
    preset("outline-blue", "Viền xanh rỗng", &["#ffffff"], Some(("#2b579a", 2.0)), Look::Plain),
    preset("outline-shadow", "Viền đen đổ bóng", &["#ffffff"], Some(("#111827", 2.0)), Look::Shadow("#94a3b8")),
    preset("gold", "Vàng kim", &["#fde68a", "#b45309", "#fde68a"], Some(("#78350f", 1.0)), Look::Plain),
    preset("shadow-blue", "Bóng đổ xanh", &["#2b579a"], None, Look::Shadow("#a5b4fc")),
    preset("glow", "Phát sáng", &["#7c3aed"], None, Look::Glow("#c4b5fd")),
    preset("reflect", "Phản chiếu", &["#0ea5e9", "#0369a1"], None, Look::Mirrored),
    preset("extrude", "Nổi khối", &["#ef4444"], None, Look::Raised("#7f1d1d")),
    preset("rainbow", "Cầu vồng", &["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7"], None, Look::Plain),
    preset("ice", "Băng giá", &["#ffffff", "#7dd3fc"], Some(("#0369a1", 1.0)), Look::Plain),
];
pub(super) const BENDS: [(&str, &str); 5] = [("Thẳng", "none"), ("Vòm lên", "arc-up"), ("Vòm xuống", "arc-down"), ("Gợn sóng", "wave"), ("Nghiêng", "slant")];
pub(super) const USUAL_SIZE: f32 = 48.0;

struct Sheet {
    size: f32,
    width: f32,
    height: f32,
    baseline: f32,
    middle: f32,
    path: String,
}

fn lay(preset: &Preset, bend: &str, (size, words): (f32, f32)) -> Sheet {
    let curved = matches!(bend, "arc-up" | "arc-down" | "wave");
    let long = if curved { words * 1.15 } else { words };
    let rise = if bend == "wave" { size * 0.5 } else if curved { long * 0.22 } else { 0.0 };
    let left = size * 0.5;
    let (right, middle) = (left + long, left + long / 2.0);
    let baseline = match bend {
        "arc-up" => size * 1.2 + rise,
        "arc-down" => size * 1.2,
        "wave" => size * 1.1 + rise,
        _ => size * 1.15,
    };
    let path = match bend {
        "arc-up" => format!("M{left} {baseline} Q{middle} {} {right} {baseline}", baseline - rise * 2.0),
        "arc-down" => format!("M{left} {baseline} Q{middle} {} {right} {baseline}", baseline + rise * 2.0),
        "wave" => {
            let (near, up) = (left + long * 0.25, baseline - rise * 1.6);
            format!("M{left} {baseline} C{near} {up} {near} {up} {middle} {baseline} S{} {} {right} {baseline}", right - long * 0.25, baseline + rise * 1.6)
        }
        _ => String::new(),
    };
    let tall = (size * 1.5 + rise + if bend == "wave" { rise } else { 0.0 }).ceil();
    let height = tall + if preset.look == Look::Mirrored { (size * 0.9).ceil() } else { 0.0 };
    Sheet { size, width: (long + size + if bend == "slant" { size * 0.5 } else { 0.0 }).ceil(), height, baseline, middle, path }
}

fn definitions(preset: &Preset, sheet: &Sheet) -> String {
    let mut defs = String::new();
    if let [_, .., _] = preset.fill {
        let (across, down) = if preset.id == "rainbow" { (1, 0) } else { (0, 1) };
        let last = (preset.fill.len() - 1) as f32;
        let stops: String = preset.fill.iter().enumerate().map(|(index, color)| format!(r#"<stop offset="{}%" stop-color="{color}"/>"#, index as f32 / last * 100.0)).collect();
        defs += &format!(r#"<linearGradient id="wa-fill" x1="0" y1="0" x2="{across}" y2="{down}">{stops}</linearGradient>"#);
    }
    if let Look::Glow(color) = preset.look {
        let blur = (sheet.size / 14.0).max(2.0);
        defs += &format!(r#"<filter id="wa-glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{blur}" result="b"/><feFlood flood-color="{color}"/><feComposite in2="b" operator="in"/><feMerge><feMergeNode/><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>"#);
    }
    if preset.look == Look::Mirrored {
        defs += &format!(r##"<linearGradient id="wa-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fff" stop-opacity="0.45"/><stop offset="100%" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="wa-mask"><rect x="0" y="{}" width="{}" height="{}" fill="url(#wa-fade)"/></mask>"##, sheet.baseline, sheet.width, sheet.size);
    }
    if !sheet.path.is_empty() {
        defs += &format!(r#"<path id="wa-path" d="{}" fill="none"/>"#, sheet.path);
    }
    defs
}

fn layers(preset: &Preset, sheet: &Sheet, (words, font): (&str, &str)) -> String {
    let (size, baseline) = (sheet.size, sheet.baseline);
    let anchor = if sheet.path.is_empty() { format!(r#"x="{}" y="{baseline}" text-anchor="middle""#, sheet.middle) } else { String::new() };
    let words = escaped(words);
    let content = if sheet.path.is_empty() { words } else { format!(r##"<textPath href="#wa-path" startOffset="50%" text-anchor="middle">{words}</textPath>"##) };
    let text = |extra: &str| format!(r#"<text {anchor} font-family="{}, Arial, sans-serif" font-size="{size}" font-weight="700" {extra}>{content}</text>"#, escaped(font));
    let moved = |by: f32, color: &str| format!(r#"<g transform="translate({by} {by})">{}</g>"#, text(&format!(r#"fill="{color}""#)));
    let fill = if preset.fill.len() > 1 { "url(#wa-fill)" } else { preset.fill[0] };
    let stroke = preset.stroke.map(|(color, width)| format!(r#"stroke="{color}" stroke-width="{width}" paint-order="stroke""#)).unwrap_or_default();
    let glow = if matches!(preset.look, Look::Glow(_)) { r#"filter="url(#wa-glow)""# } else { "" };
    let front = text(&format!(r#"fill="{fill}" {stroke} {glow}"#));
    match preset.look {
        Look::Shadow(color) => moved(size * 0.05, color) + &front,
        Look::Raised(color) => (1..=(size * 0.07).ceil() as u32).rev().map(|step| moved(step as f32, color)).collect::<String>() + &front,
        Look::Mirrored if sheet.path.is_empty() => front + &format!(r#"<g mask="url(#wa-mask)"><g transform="translate(0 {}) scale(1 -1)">{}</g></g>"#, baseline * 2.0 + size * 0.1, text(&format!(r#"fill="{fill}""#))),
        _ => front,
    }
}

pub(super) fn word_art_source(spec: &Value, measured: f32) -> String {
    let word = |key: &str| spec[key].as_str().unwrap_or_default();
    let preset = PRESETS.iter().find(|preset| preset.id == word("preset")).unwrap_or(&PRESETS[0]);
    let size = spec["size"].as_f64().map_or(USUAL_SIZE, |size| size as f32);
    let sheet = lay(preset, word("transform"), (size, measured));
    let slant = if word("transform") == "slant" { format!(r#"transform="skewX(-12) translate({} 0)""#, size * 0.35) } else { String::new() };
    let (width, height) = (sheet.width, sheet.height);
    data_url(&format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}"><defs>{}</defs><g {slant}>{}</g></svg>"#, definitions(preset, &sheet), layers(preset, &sheet, (word("text"), word("font")))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_word_art_can_be_drawn() {
        for preset in &PRESETS {
            for bend in BENDS {
                let source = word_art_source(&json!({"text": "Chữ & <nghệ thuật>", "preset": preset.id, "font": "Arial", "size": 48, "transform": bend.1}), 300.0);
                assert!(office_doc::draws(&source), "{} {}", preset.id, bend.1);
            }
        }
    }
}
