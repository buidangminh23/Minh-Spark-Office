use crate::address::Area;
use crate::book::{SheetId, Style};
use crate::cell::{Cell, Value};
use crate::document::{Change, Document, Focus};
use crate::error::SheetError;
use serde_json::{json, Map, Value as Json};

const FONT_KEYS: [&str; 8] = ["ff", "fs", "bl", "it", "ul", "st", "va", "cl"];
const READ_FROM_EXCEL: &str = "xl-link-";
const LINK_RANGE: u64 = 0;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Address(String),
    Place(SheetId, Area),
    Gone,
}

fn ranges(rich: &Json) -> &[Json] {
    rich.get("body").and_then(|body| body.get("customRanges")).and_then(Json::as_array).map_or(&[], Vec::as_slice)
}

fn address(range: &Json) -> Option<&str> {
    if range.get("rangeType").and_then(Json::as_u64) != Some(LINK_RANGE) {
        return None;
    }
    range.get("properties")?.get("url")?.as_str().filter(|url| !url.is_empty())
}

pub(crate) fn has_only_one_link(rich: &Json) -> bool {
    matches!(ranges(rich), [range] if address(range).is_some())
}

impl Cell {
    pub fn link(&self) -> Option<&str> {
        address(ranges(self.rich_text()?).first()?)
    }

    fn rich_body(&mut self) -> Option<&mut Map<String, Json>> {
        self.rest.as_mut()?.get_mut("p")?.get_mut("body")?.as_object_mut()
    }

    pub(crate) fn unlink(&mut self) {
        if self.link().is_none() {
            return;
        }
        let is_plain = self.rich_text().and_then(|rich| rich.get("id")?.as_str()).is_some_and(|id| id.starts_with(READ_FROM_EXCEL));
        if let Some(body) = self.rich_body() {
            body.remove("customRanges");
        }
        if let Some(rest) = self.rest.as_mut().filter(|_| is_plain) {
            rest.remove("p");
        }
        if self.rest.as_ref().is_some_and(|rest| rest.is_empty()) {
            self.rest = None;
        }
    }

    pub(crate) fn keep_link(&mut self, old: Json) {
        let Value::Text(text) = &self.value else { return };
        let words = text.replace("\r\n", "\r").replace('\n', "\r");
        let length = words.encode_utf16().count();
        if length == 0 || self.is_formula() {
            return;
        }
        let paragraphs: Vec<Json> = words.encode_utf16().chain([u16::from(b'\r')]).enumerate().filter(|(_, unit)| *unit == u16::from(b'\r')).map(|(index, _)| json!({ "startIndex": index })).collect();
        let mut rich = old;
        let Some(body) = rich.get_mut("body").and_then(Json::as_object_mut) else { return };
        let look = body.get("textRuns").and_then(|runs| runs.get(0)?.get("ts").cloned()).unwrap_or_else(|| json!({}));
        let Some(mut range) = body.get("customRanges").and_then(|ranges| ranges.get(0).cloned()) else { return };
        range["startIndex"] = 0.into();
        range["endIndex"] = (length - 1).into();
        body.insert("dataStream".to_owned(), format!("{words}\r\n").into());
        body.insert("textRuns".to_owned(), json!([{ "st": 0, "ed": length, "ts": look }]));
        body.insert("paragraphs".to_owned(), paragraphs.into());
        body.insert("customRanges".to_owned(), json!([range]));
        self.rest.get_or_insert_default().insert("p".to_owned(), rich);
    }

    pub(crate) fn follow_font(&mut self, before: &Style, after: &Style) {
        let changed: Vec<&str> = FONT_KEYS.into_iter().filter(|key| before.get(*key) != after.get(*key)).collect();
        if changed.is_empty() {
            return;
        }
        let runs = self.rich_body().and_then(|body| body.get_mut("textRuns")?.as_array_mut());
        for look in runs.into_iter().flatten().filter_map(|run| run.get_mut("ts")?.as_object_mut()) {
            for key in &changed {
                match after.get(*key) {
                    Some(value) => look.insert((*key).to_owned(), value.clone()),
                    None => look.remove(*key),
                };
            }
        }
    }
}

impl Document {
    pub fn link_at(&self, sheet: &str, row: u32, column: u32) -> Option<Target> {
        let page = self.sheet(sheet).ok()?;
        let (row, column) = page.merge_at(row, column).map_or((row, column), |merge| (merge.top, merge.left));
        let link = page.cell(row, column)?.link()?;
        let Some(place) = link.strip_prefix("#gid=") else { return Some(Target::Address(link.to_owned())) };
        let (id, range) = place.split_once("&range=").unwrap_or((place, "A1"));
        let found = self.sheet(id).ok().zip(Area::parse(range)).filter(|(sheet, area)| area.bottom < sheet.row_count && area.right < sheet.column_count);
        Some(found.map_or(Target::Gone, |(sheet, area)| Target::Place(sheet.id.clone(), area)))
    }

    pub fn unlink(&mut self, sheet: &SheetId, area: Area) -> Result<(), SheetError> {
        let linked = self.existing(sheet, area)?.into_iter().filter(|(_, _, cell)| cell.link().is_some());
        let changes = linked.map(|(row, column, mut cell)| {
            cell.unlink();
            Change::Cell(sheet.clone(), row, column, Some(cell))
        });
        let changes = changes.collect();
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }
}
