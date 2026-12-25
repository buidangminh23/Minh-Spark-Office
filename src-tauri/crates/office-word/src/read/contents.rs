use super::fields::words;
use crate::json::Attrs;
use crate::xml::Element;
use serde_json::{Map, Value};

const HEADING_STYLES: [&str; 2] = ["TOCHeading", "TOC Heading"];
const DEFAULT_LEVELS: u64 = 3;

fn levels(instruction: &str) -> u64 {
    let words = words(instruction);
    let range = words.iter().position(|word| word == "\\o").and_then(|at| words.get(at + 1));
    range.and_then(|range| range.rsplit('-').next()).and_then(|last| last.parse().ok()).unwrap_or(DEFAULT_LEVELS)
}

pub fn look(element: &Element) -> Attrs {
    let instruction: String = element.descendants("instrText").iter().map(|text| text.text()).collect();
    let titled = element.descendants("p").into_iter().find(|paragraph| paragraph.child("pPr").and_then(|own| own.child_attr("pStyle", "val")).is_some_and(|style| HEADING_STYLES.contains(&style)));
    let title = titled.map(super::regions::plain_text).filter(|title| !title.is_empty());
    let mut out = Map::from_iter([("showTitle".to_owned(), Value::from(title.is_some())), ("levels".to_owned(), Value::from(levels(&instruction).clamp(1, 6)))]);
    if let Some(title) = title {
        out.insert("titleText".to_owned(), title.into());
    }
    if instruction.contains("\\n") {
        out.insert("showPages".to_owned(), false.into());
    }
    out
}
