use super::board::DROP;
use super::outline::{items, Item};
use super::{plans, rows, Catalog};
use crate::doc::drawing::{data_url, escaped};
use serde_json::Value;

const FONT: &str = "Arial, sans-serif";
const LETTER: f64 = 0.56;
const LEADING: f64 = 1.25;
const FEWEST_LETTERS: usize = 4;
pub(super) const DARK: &str = "#1f2430";
pub(super) const GRAY: &str = "#94a3b8";
pub(super) const ARROW: &str = r##"<defs><marker id="sa" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="#94a3b8"/></marker></defs>"##;

#[derive(Clone, Copy)]
pub(super) struct Look(pub f64, pub &'static str, pub u32);

pub(super) const fn white(size: f64) -> Look {
    Look(size, "#ffffff", 600)
}

pub(super) const fn plain(size: f64) -> Look {
    Look(size, "#ffffff", 400)
}

pub(super) const fn dark(size: f64) -> Look {
    Look(size, DARK, 400)
}

pub(super) struct Sheet {
    pub width: f64,
    pub height: f64,
    pub body: String,
}

pub(super) struct Colors(Vec<String>);

impl Colors {
    pub fn at(&self, index: usize) -> &str {
        self.0.get(index % self.0.len().max(1)).map_or(DARK, String::as_str)
    }
}

fn wrapped(text: &str, most: usize) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for word in text.split_whitespace() {
        match lines.last_mut().filter(|line| line.chars().count() + 1 + word.chars().count() <= most) {
            Some(line) => {
                line.push(' ');
                line.push_str(word);
            }
            None => lines.push(word.to_owned()),
        }
    }
    lines
}

pub(super) fn label((x, y): (f64, f64), text: &str, width: f64, Look(size, color, weight): Look) -> String {
    let lines = wrapped(text, ((width / (size * LETTER)) as usize).max(FEWEST_LETTERS));
    let top = y - (lines.len().saturating_sub(1)) as f64 * size * LEADING / 2.0 + size * DROP;
    let spans: String = lines.iter().enumerate().map(|(index, line)| format!(r#"<tspan x="{x}" y="{}">{}</tspan>"#, top + index as f64 * size * LEADING, escaped(line))).collect();
    format!(r#"<text x="{x}" text-anchor="middle" font-family="{FONT}" font-size="{size}" font-weight="{weight}" fill="{color}">{spans}</text>"#)
}

pub(super) fn block([x, y, width, height]: [f64; 4], round: f64, look: &str) -> String {
    format!(r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="{round}" {look}/>"#)
}

pub(super) fn filled(color: &str) -> String {
    format!(r#"fill="{color}""#)
}

pub(super) fn framed(fill: &str, stroke: &str, width: f64) -> String {
    format!(r#"fill="{fill}" stroke="{stroke}" stroke-width="{width}""#)
}

pub(super) fn disc((x, y): (f64, f64), radius: f64, look: &str) -> String {
    format!(r#"<circle cx="{x}" cy="{y}" r="{radius}" {look}/>"#)
}

pub(super) fn area(points: &[(f64, f64)], color: &str) -> String {
    let points: Vec<String> = points.iter().map(|(x, y)| format!("{x},{y}")).collect();
    format!(r#"<polygon points="{}" fill="{color}"/>"#, points.join(" "))
}

pub(super) fn link(path: &str, color: &str, (width, is_arrow): (f64, bool)) -> String {
    let end = if is_arrow { r##" marker-end="url(#sa)""## } else { "" };
    format!(r#"<path d="{path}" fill="none" stroke="{color}" stroke-width="{width}"{end}/>"#)
}

pub(super) fn most_children(items: &[Item]) -> usize {
    items.iter().map(|item| item.children.len()).max().unwrap_or_default()
}

fn drawn(kind: &str, items: &[Item], colors: &Colors) -> Sheet {
    let draw = match kind {
        "vlist" => rows::upright,
        "process" => rows::process,
        "matrix" => rows::matrix,
        "timeline" => rows::timeline,
        "chevron" => rows::chevrons,
        "bending" => rows::bending,
        "steps" => rows::steps,
        "compare" => rows::compare,
        "grid" => rows::grid,
        "circles" => rows::circles,
        "stacked" => rows::stacked,
        "cycle" => plans::cycle,
        "hierarchy" => plans::hierarchy,
        "relationship" => plans::relationship,
        "pyramid" => plans::pyramid,
        "funnel" => plans::funnel,
        "target" => plans::target,
        "radial" => plans::radial,
        "growth" => plans::growth,
        "gear" => plans::gears,
        "balance" => plans::balance,
        _ => rows::list,
    };
    draw(items, colors)
}

pub(in crate::doc) fn diagram_source(spec: &Value) -> String {
    let word = |key: &str| spec[key].as_str().unwrap_or_default();
    let sheet = drawn(word("layout"), &items(word("text")), &Colors(Catalog::diagrams().colors(word("palette"))));
    let (width, height) = (sheet.width.ceil().max(1.0) + 2.0, sheet.height.ceil().max(1.0) + 2.0);
    data_url(&format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="-1 -1 {width} {height}">{}</svg>"#, sheet.body))
}

pub(in crate::doc) fn diagram_label(text: &str) -> String {
    items(text).iter().map(|item| item.text.as_str()).collect::<Vec<_>>().join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_diagram_is_drawn() {
        for kind in Catalog::diagrams().kinds {
            for text in [kind.raw.as_str(), "", "Một mục & <thẻ>", "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk"] {
                let source = diagram_source(&json!({"layout": kind.id, "text": text, "palette": "green"}));
                assert!(!source.contains("NaN") && !source.contains("inf"), "{} {text}", kind.id);
                let drawn = office_doc::draw(&source, (300, 200)).unwrap_or_else(|| panic!("{} {text}", kind.id));
                let coloured = drawn.pixels().as_chunks::<4>().0.iter().filter(|pixel| pixel[3] > 0).count();
                assert!(text.is_empty() || coloured > 200, "{} {text} {coloured}", kind.id);
            }
        }
    }
}
