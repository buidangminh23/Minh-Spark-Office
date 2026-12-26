use crate::book::{Book, Line, Sheet, Style};
use crate::cell::{Cell, StyleRef};
use crate::document::Document;
use serde_json::{json, Value as Json};
use std::sync::Arc;

const STYLE: &str = "s";

pub(crate) type LayerIds = [Option<Arc<str>>; 3];

fn line_id(line: Option<&Line>) -> Option<&str> {
    line?.rest.get(STYLE)?.as_str()
}

fn lines(sheet: &Sheet, row: u32, column: u32) -> [Option<&str>; 2] {
    [line_id(sheet.rows.get(&row)), line_id(sheet.columns.get(&column))]
}

pub(crate) fn is_layered(sheet: &Sheet, row: u32, column: u32) -> bool {
    lines(sheet, row, column).iter().any(Option::is_some)
}

pub(crate) fn layer_ids(sheet: &Sheet, row: u32, column: u32) -> LayerIds {
    let own = match sheet.cell(row, column).map(|cell| &cell.style) {
        Some(StyleRef::Named(id)) => Some(id.clone()),
        _ => None,
    };
    let [row, column] = lines(sheet, row, column);
    [row.map(Arc::from), column.map(Arc::from), own]
}

fn lay(style: &mut Style, layer: &Style) {
    for (key, value) in layer {
        if value.is_null() {
            style.remove(key);
        } else {
            style.insert(key.clone(), value.clone());
        }
    }
}

pub(crate) fn composed(document: &Document, sheet: &str, ids: &LayerIds, inline: Option<&Style>) -> Style {
    let mut style = document.book.base_style(sheet);
    for layer in ids.iter().flatten().filter_map(|id| document.book.styles.get(id)).map(AsRef::as_ref).chain(inline) {
        lay(&mut style, layer);
    }
    style
}

pub(crate) fn name_line_styles(book: &mut Book) {
    let mut sheets = std::mem::take(&mut book.sheets);
    for line in sheets.values_mut().flat_map(|sheet| sheet.rows.values_mut().chain(sheet.columns.values_mut())) {
        let Some(Json::Object(style)) = line.rest.get_mut(STYLE).filter(|style| style.is_object()).map(Json::take) else { continue };
        match book.intern(style) {
            StyleRef::Named(id) => line.rest.insert(STYLE.to_owned(), json!(id.as_ref())),
            _ => line.rest.remove(STYLE),
        };
    }
    book.sheets = sheets;
}

fn plain_value(key: &str) -> Json {
    match key {
        "bl" | "it" | "ht" | "vt" | "tb" | "stf" => json!(0),
        "ul" | "st" => json!({ "s": 0 }),
        "va" => json!(1),
        "cl" => json!({ "rgb": "#000000" }),
        "bg" => json!({ "rgb": "" }),
        "tr" => json!({ "a": 0 }),
        "pd" => json!({ "t": 0, "b": 2, "l": 2, "r": 2 }),
        "n" => json!({ "pattern": "General" }),
        _ => Json::Null,
    }
}

impl Document {
    pub fn pattern_at(&self, sheet: &str, row: u32, column: u32) -> Option<&str> {
        let page = self.book.sheets.get(sheet)?;
        let own = self.style_of(page.cell(row, column)).and_then(|style| style.get("n"));
        let [row, column] = lines(page, row, column);
        let format = own.or_else(|| [column, row].into_iter().flatten().find_map(|id| self.book.styles.get(id)?.get("n")))?;
        format.get("pattern")?.as_str()
    }

    pub fn shown_style(&self, sheet: &str, row: u32, column: u32) -> Style {
        let Ok(page) = self.sheet(sheet) else { return Style::new() };
        let inline = match page.cell(row, column).map(|cell| &cell.style) {
            Some(StyleRef::Inline(style)) => Some(&**style),
            _ => None,
        };
        composed(self, sheet, &layer_ids(page, row, column), inline)
    }

    fn line_style(&self, sheet: &str, row: u32, column: u32) -> Style {
        let mut style = Style::new();
        let ids = self.book.sheets.get(sheet).map_or([None; 2], |page| lines(page, row, column));
        ids.into_iter().flatten().filter_map(|id| self.book.styles.get(id)).for_each(|layer| lay(&mut style, layer));
        style
    }

    pub(crate) fn whole_style(&self, sheet: &str, row: u32, column: u32, own: &StyleRef) -> Style {
        let mut style = self.line_style(sheet, row, column);
        if style.is_empty() {
            return self.book.style(own).cloned().unwrap_or_default();
        }
        if let Some(own) = self.book.style(own) {
            lay(&mut style, own);
        }
        style
    }

    pub(crate) fn settled_style(&mut self, sheet: &str, row: u32, column: u32, whole: Style) -> StyleRef {
        let under = self.line_style(sheet, row, column);
        if under.is_empty() {
            return self.book.intern(whole);
        }
        let base = self.book.base_style(sheet);
        let mut own: Style = under.keys().filter(|key| !whole.contains_key(*key)).map(|key| (key.clone(), base.get(key).cloned().unwrap_or_else(|| plain_value(key)))).collect();
        own.extend(whole.into_iter().filter(|(key, value)| under.get(key) != Some(value)));
        self.book.intern(own)
    }

    pub(crate) fn carried_style(&mut self, sheet: &str, from: (u32, u32), to: (u32, u32), style: &StyleRef) -> StyleRef {
        let layered = |(row, column)| self.book.sheets.get(sheet).is_some_and(|page| is_layered(page, row, column));
        if from == to || !(layered(from) || layered(to)) {
            return style.clone();
        }
        let whole = self.whole_style(sheet, from.0, from.1, style);
        self.settled_style(sheet, to.0, to.1, whole)
    }

    pub(crate) fn lifted_cell(&self, sheet: &Sheet, row: u32, column: u32) -> Option<Cell> {
        let cell = sheet.cell(row, column);
        if !is_layered(sheet, row, column) {
            return cell.cloned();
        }
        let mut cell = cell.cloned().unwrap_or_default();
        cell.style = StyleRef::Inline(self.whole_style(&sheet.id, row, column, &cell.style).into());
        Some(cell)
    }

    pub(crate) fn landed_style(&mut self, sheet: &str, row: u32, column: u32, style: &StyleRef) -> StyleRef {
        let layered = self.book.sheets.get(sheet).is_some_and(|page| is_layered(page, row, column));
        if !layered && !matches!(style, StyleRef::Inline(_)) {
            return style.clone();
        }
        let whole = self.book.style(style).cloned().unwrap_or_default();
        self.settled_style(sheet, row, column, whole)
    }
}
