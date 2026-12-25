use crate::book::{Book, Style};
use crate::calc::resources;
use crate::error::SheetError;
use serde_json::Value as Json;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Missing {
    Drawings,
    ConditionalFormats,
    Validation,
    Filters,
    Notes,
    Comments,
    Macros,
    Outlines,
    RotatedText,
    RichObjects,
    Functions,
    Protection,
    Tables,
    PrintAreas,
    ColumnFormats,
    ArrayFormulas,
    Other,
}

const DEFINED_NAMES: &str = "SHEET_DEFINED_NAME_PLUGIN";
const ARRAY_KEY: &str = "office23Array";

fn is_hollow(json: &Json) -> bool {
    match json {
        Json::Null => true,
        Json::String(text) => text.is_empty(),
        Json::Array(items) => items.iter().all(is_hollow),
        Json::Object(entries) => entries.values().all(is_hollow),
        Json::Bool(_) | Json::Number(_) => false,
    }
}

fn resource_kind(name: &str) -> Missing {
    match name {
        name if name.contains("CONDITIONAL_FORMATTING") => Missing::ConditionalFormats,
        name if name.contains("DATA_VALIDATION") => Missing::Validation,
        name if name.contains("DRAWING") => Missing::Drawings,
        name if name.contains("FILTER") => Missing::Filters,
        name if name.contains("NOTE") => Missing::Notes,
        name if name.contains("COMMENT") => Missing::Comments,
        _ => Missing::Other,
    }
}

pub fn missing(book: &Book) -> Result<Vec<Missing>, SheetError> {
    let mut found: Vec<Missing> = resources(book)?.into_iter().filter(|(name, data)| name.as_ref() != DEFINED_NAMES && !is_hollow(data)).map(|(name, _)| resource_kind(&name)).collect();
    let extras = [("comments", Missing::Comments), ("macros", Missing::Macros), ("vba", Missing::Macros), ("formButtons", Missing::Macros), ("formImages", Missing::Drawings), ("outlines", Missing::Outlines)];
    for (key, kind) in extras {
        let Some(raw) = book.content.get(key) else { continue };
        if !is_hollow(&serde_json::from_str(raw.get())?) {
            found.push(kind);
        }
    }
    found.extend(tracked_ranges(book)?);
    if book.sheets.values().flat_map(|sheet| sheet.columns.values()).any(|column| column.rest.get("s").is_some_and(|style| !is_hollow(style))) {
        found.push(Missing::ColumnFormats);
    }
    if is_protected(book)? {
        found.push(Missing::Protection);
    }
    if book.styles.values().any(|style| is_rotated(style)) {
        found.push(Missing::RotatedText);
    }
    let cells = || book.sheets.values().flat_map(|sheet| sheet.cells.values()).flat_map(|cells| cells.values());
    if cells().filter_map(|cell| cell.rich_text()).any(has_objects) {
        found.push(Missing::RichObjects);
    }
    if cells().any(|cell| cell.custom(ARRAY_KEY).is_some()) {
        found.push(Missing::ArrayFormulas);
    }
    found.sort_unstable();
    found.dedup();
    Ok(found)
}

fn tracked_ranges(book: &Book) -> Result<Vec<Missing>, SheetError> {
    let part = |key: &str| book.content.get(key).map_or(Ok(Json::Null), |raw| serde_json::from_str(raw.get()));
    let (excel, print, source): (Json, Json, Json) = (part("excel")?, part("printSettings")?, part("sourcePackage")?);
    let named = book.workbook.get("tables").map_or(Ok(Json::Null), |raw| serde_json::from_str(raw.get()))?;
    let checks = [(excel.get("tables"), Missing::Tables), (Some(&named), Missing::Tables), (print.get("printAreas"), Missing::PrintAreas), (source.get("dataTables"), Missing::ArrayFormulas)];
    Ok(checks.into_iter().filter(|(value, _)| value.is_some_and(|value| !is_hollow(value))).map(|(_, kind)| kind).collect())
}

fn is_protected(book: &Book) -> Result<bool, SheetError> {
    let Some(raw) = book.content.get("excel") else { return Ok(false) };
    let excel: Json = serde_json::from_str(raw.get())?;
    let set = |key: &str| excel.get("protection").and_then(|protection| protection.get(key));
    Ok(set("structure").is_some_and(|structure| !structure.is_null()) || set("sheets").and_then(Json::as_object).is_some_and(|sheets| sheets.values().any(|sheet| !sheet.is_null())))
}

fn is_rotated(style: &Style) -> bool {
    let Some(rotation) = style.get("tr") else { return false };
    let number = |key: &str| rotation.get(key).and_then(Json::as_f64).unwrap_or(0.0);
    number("a") != 0.0 || number("v") != 0.0
}

fn has_objects(rich: &Json) -> bool {
    let body = rich.get("body");
    let filled = |key: &str| body.and_then(|body| body.get(key)).is_some_and(|items| !is_hollow(items));
    filled("customBlocks") || filled("customRanges") || filled("tables") || rich.get("drawings").is_some_and(|drawings| !is_hollow(drawings))
}
