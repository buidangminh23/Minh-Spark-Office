use crate::address::Area;
use crate::calc::{resources, RESOURCES};
use crate::document::Document;
use crate::formula::{Axis, Structure};
use serde_json::{json, Map, Value as Json};

pub(crate) const FILTERS: &str = "SHEET_FILTER_PLUGIN";

pub(crate) fn is_plain(filters: &Json) -> bool {
    let is_empty = |filter: &Json, key: &str| filter.get(key).is_none_or(|value| value.is_null() || value.as_array().is_some_and(Vec::is_empty));
    filters.as_object().is_some_and(|filters| filters.values().all(|filter| filter.is_null() || (area(filter).is_some() && is_empty(filter, "filterColumns") && is_empty(filter, "cachedFilteredOut"))))
}

fn area(filter: &Json) -> Option<Area> {
    let edge = |key: &str| filter.get("ref")?.get(key)?.as_u64().and_then(|edge| u32::try_from(edge).ok());
    Some(Area::new(edge("startRow")?, edge("startColumn")?, edge("endRow")?, edge("endColumn")?))
}

pub(crate) fn restructured(filters: &mut Map<String, Json>, id: &str, structure: &Structure) {
    let Some(old) = filters.get(id).and_then(area) else { return };
    let moved = match structure.axis {
        Axis::Rows => structure.moved(old.top).and_then(|_| structure.moved_span(old.top, old.bottom)).map(|(top, bottom)| Area { top, bottom, ..old }),
        Axis::Columns => structure.moved_span(old.left, old.right).map(|(left, right)| Area { left, right, ..old }),
    };
    match moved {
        Some(area) => filters[id]["ref"] = json!({ "startRow": area.top, "endRow": area.bottom, "startColumn": area.left, "endColumn": area.right }),
        None => drop(filters.remove(id)),
    }
}

impl Document {
    pub fn filter_area(&self, sheet: &str) -> Option<Area> {
        self.book.workbook.get(RESOURCES).filter(|raw| raw.get().contains(FILTERS))?;
        let (_, filters) = resources(&self.book).ok()?.into_iter().find(|(name, _)| name.as_ref() == FILTERS)?;
        area(filters.get(sheet)?)
    }
}
