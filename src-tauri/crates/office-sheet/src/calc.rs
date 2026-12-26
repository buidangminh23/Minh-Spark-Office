use crate::address::Area;
use crate::book::{Book, SheetId};
use crate::cell::{Cell, Value};
use crate::error::SheetError;
use crate::filter::FILTERS;
use crate::formula::REF_ERROR;
use ironcalc_base::cell::CellValue;
use ironcalc_base::types::Cell as EngineCell;
use ironcalc_base::Model;
use serde_json::value::{to_raw_value, RawValue};
use serde_json::{Map, Value as Json};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

const ENGINE_LOCALE: &str = "en";
const FALLBACK_TIMEZONE: &str = "UTC";
pub const RESOURCES: &str = "resources";
const DEFINED_NAMES: &str = "SHEET_DEFINED_NAME_PLUGIN";
const EVERY_SHEET: &str = "AllDefaultWorkbook";

pub type Place = (SheetId, u32, u32);

#[derive(Default)]
pub struct Calc {
    model: Option<Model<'static>>,
    order: HashMap<SheetId, u32>,
    formulas: BTreeSet<Place>,
    spills: HashMap<Place, Value>,
    spill_areas: Vec<(SheetId, Area)>,
}

fn engine(error: String) -> SheetError {
    SheetError::Formula(error)
}

fn position(row: u32, column: u32) -> (i32, i32) {
    (row as i32 + 1, column as i32 + 1)
}

fn value_of(value: CellValue) -> Value {
    match value {
        CellValue::None => Value::Empty,
        CellValue::String(text) => Value::Text(text.into()),
        CellValue::Number(number) => Value::Number(number),
        CellValue::Boolean(flag) => Value::Boolean(flag),
    }
}

fn is_error(value: &Value) -> bool {
    matches!(value, Value::Text(text) if text.starts_with('#') && (text.ends_with('!') || text.ends_with('?') || text.ends_with("#N/A") || text.ends_with("IMPL")))
}

fn new_model() -> Result<Model<'static>, SheetError> {
    let mut model = Model::new_empty("book", ENGINE_LOCALE, FALLBACK_TIMEZONE, ENGINE_LOCALE).map_err(engine)?;
    if let Ok(timezone) = iana_time_zone::get_timezone() {
        if model.set_timezone(&timezone).is_err() {
            model.set_timezone(FALLBACK_TIMEZONE).map_err(engine)?;
        }
    }
    Ok(model)
}

impl Calc {
    pub fn rebuild(&mut self, book: &mut Book) -> Result<(), SheetError> {
        *self = Self::default();
        for (id, sheet) in &book.sheets {
            for (&row, cells) in &sheet.cells {
                self.formulas.extend(cells.iter().filter(|(_, cell)| cell.is_formula()).map(|(&column, _)| (id.clone(), row, column)));
            }
        }
        if self.formulas.is_empty() {
            return Ok(());
        }
        let mut model = new_model()?;
        for (index, id) in book.order.iter().enumerate() {
            let name = &book.sheet(id)?.name;
            if index == 0 {
                model.rename_sheet_by_index(0, name).map_err(engine)?;
            } else {
                model.add_sheet(name).map_err(engine)?;
            }
            self.order.insert(id.clone(), index as u32);
        }
        add_defined_names(&mut model, book, &self.order)?;
        for (id, sheet) in &book.sheets {
            for (&row, cells) in &sheet.cells {
                for (&column, cell) in cells {
                    write_cell(&mut model, self.order[id], row, column, cell)?;
                }
            }
        }
        self.model = Some(model);
        self.evaluate(book)
    }

    pub fn update(&mut self, book: &mut Book, places: &[Place]) -> Result<(), SheetError> {
        for place in places {
            let formula = book.sheets.get(&place.0).and_then(|sheet| sheet.cell(place.1, place.2)).is_some_and(Cell::is_formula);
            if formula { self.formulas.insert(place.clone()) } else { self.formulas.remove(place) };
        }
        if self.formulas.is_empty() {
            *self = Self::default();
            return Ok(());
        }
        let Some(model) = self.model.as_mut() else { return self.rebuild(book) };
        for (id, row, column) in places {
            let Some(&sheet) = self.order.get(id) else { return self.rebuild(book) };
            let (engine_row, engine_column) = position(*row, *column);
            model.set_user_input(sheet, engine_row, engine_column, String::new()).map_err(engine)?;
            if let Some(cell) = book.sheet(id)?.cell(*row, *column) {
                write_cell(model, sheet, *row, *column, cell)?;
            }
        }
        self.evaluate(book)
    }

    pub fn evaluate(&mut self, book: &mut Book) -> Result<(), SheetError> {
        let Some(model) = self.model.as_mut() else { return Ok(()) };
        model.evaluate();
        self.spills.clear();
        self.spill_areas.clear();
        for place in &self.formulas {
            let (id, row, column) = place;
            let sheet = self.order[id];
            let (engine_row, engine_column) = position(*row, *column);
            let value = value_of(model.get_cell_value_by_index(sheet, engine_row, engine_column).map_err(engine)?);
            let Some(cell) = book.sheet_mut(id)?.cells.get_mut(row).and_then(|cells| cells.get_mut(column)) else { continue };
            if cell.shown_value() != value {
                cell.set_value(value);
            }
            let spill = model.workbook.worksheet(sheet).map_err(engine)?.cell(engine_row, engine_column).and_then(|cell| match cell.as_ref() {
                EngineCell::ArrayFormula { r, .. } if *r != (1, 1) => Some(*r),
                _ => None,
            });
            let Some((width, height)) = spill else { continue };
            let area = Area::new(*row, *column, row + height.max(1) as u32 - 1, column + width.max(1) as u32 - 1);
            for (row, column) in area.cells().skip(1) {
                let (engine_row, engine_column) = position(row, column);
                let value = value_of(model.get_cell_value_by_index(sheet, engine_row, engine_column).map_err(engine)?);
                self.spills.insert((id.clone(), row, column), value);
            }
            self.spill_areas.push((id.clone(), area));
        }
        Ok(())
    }

    pub fn spill(&self, place: &Place) -> Option<&Value> {
        self.spills.get(place)
    }

    pub fn spill_areas(&self, sheet: &str) -> Vec<Area> {
        self.spill_areas.iter().filter(|(id, _)| id.as_ref() == sheet).map(|(_, area)| *area).collect()
    }
}

pub struct SavedResults(Vec<(Place, Value)>);

impl SavedResults {
    pub fn of(book: &Book) -> Self {
        let mut results = Vec::new();
        for (id, sheet) in &book.sheets {
            for (&row, cells) in &sheet.cells {
                let kept = cells.iter().filter(|(_, cell)| cell.is_formula()).map(|(&column, cell)| ((id.clone(), row, column), cell.shown_value()));
                results.extend(kept.filter(|(_, value)| !value.is_empty() && !is_error(value)));
            }
        }
        Self(results)
    }

    pub fn first_lost(&self, book: &Book) -> Option<Place> {
        let lost = |(id, row, column): &Place| book.sheets.get(id).and_then(|sheet| sheet.cell(*row, *column)).is_some_and(|cell| is_error(&cell.value));
        self.0.iter().map(|(place, _)| place).find(|place| lost(place)).cloned()
    }
}

fn write_cell(model: &mut Model<'static>, sheet: u32, row: u32, column: u32, cell: &Cell) -> Result<(), SheetError> {
    let (row, column) = position(row, column);
    if let Some(formula) = &cell.formula {
        return model.update_cell_with_formula(sheet, row, column, formula.to_string()).map_err(engine);
    }
    match cell.shown_value() {
        Value::Empty => Ok(()),
        Value::Number(number) => model.update_cell_with_number(sheet, row, column, number),
        Value::Boolean(flag) => model.update_cell_with_bool(sheet, row, column, flag),
        Value::Text(text) => model.update_cell_with_text(sheet, row, column, &text),
    }
    .map_err(engine)
}

fn add_defined_names(model: &mut Model<'static>, book: &Book, order: &HashMap<SheetId, u32>) -> Result<(), SheetError> {
    for name in defined_names(book)?.into_iter().filter(|name| !name.formula.contains(REF_ERROR)) {
        let scope = name.sheet.as_ref().and_then(|id| order.get(id.as_str()).copied());
        model.new_defined_name(&name.name, scope, name.formula.trim_start_matches('=')).map_err(engine)?;
    }
    Ok(())
}

pub struct DefinedName {
    pub name: String,
    pub formula: String,
    pub sheet: Option<String>,
}

pub fn defined_names(book: &Book) -> Result<Vec<DefinedName>, SheetError> {
    let Some(resource) = resources(book)?.into_iter().find(|(name, _)| name.as_ref() == DEFINED_NAMES) else { return Ok(Vec::new()) };
    let Json::Object(entries) = resource.1 else { return Ok(Vec::new()) };
    let text = |entry: &Json, key: &str| entry.get(key).and_then(Json::as_str).filter(|text| !text.is_empty()).map(str::to_owned);
    Ok(entries
        .values()
        .filter_map(|entry| Some(DefinedName { name: text(entry, "name")?, formula: text(entry, "formulaOrRefString")?, sheet: text(entry, "localSheetId").filter(|id| id != EVERY_SHEET && book.sheets.contains_key(id.as_str())) }))
        .collect())
}

pub fn rewritten_resources(book: &Book, removed: Option<&SheetId>, rewrite: impl Fn(&str) -> String, refilter: impl Fn(&mut Map<String, Json>)) -> Result<Option<Box<RawValue>>, SheetError> {
    let Some(raw) = book.workbook.get(RESOURCES) else { return Ok(None) };
    let Some(mut entries) = serde_json::from_str::<Option<Vec<Json>>>(raw.get())? else { return Ok(None) };
    let mut changed = false;
    for entry in entries.iter_mut(){
        let is_filter = match entry.get("name").and_then(Json::as_str) {
            Some(DEFINED_NAMES) => false,
            Some(FILTERS) => true,
            _ => continue,
        };
        let Some(data) = entry.get_mut("data") else { continue };
        let packed = data.as_str().map(serde_json::from_str::<Json>);
        let mut names = match packed {
            Some(Ok(names)) => names,
            Some(Err(_)) => continue,
            None => data.clone(),
        };
        let Json::Object(items) = &mut names else { continue };
        if is_filter {
            let before = items.clone();
            refilter(items);
            if *items != before {
                *data = if data.is_string() { Json::String(names.to_string()) } else { names };
                changed = true;
            }
            continue;
        }
        let count = items.len();
        items.retain(|_, item| removed.is_none_or(|sheet| item.get("localSheetId").and_then(Json::as_str) != Some(sheet)));
        let mut touched = items.len() != count;
        for formula in items.values_mut().filter_map(|item| item.get_mut("formulaOrRefString")) {
            let Some(next) = formula.as_str().map(|text| (rewrite(text), text)).filter(|(next, text)| next != text).map(|(next, _)| next) else { continue };
            *formula = Json::String(next);
            touched = true;
        }
        if touched {
            *data = if data.is_string() { Json::String(names.to_string()) } else { names };
            changed = true;
        }
    }
    Ok(if changed { Some(to_raw_value(&entries)?) } else { None })
}

pub fn resources(book: &Book) -> Result<Vec<(Arc<str>, Json)>, SheetError> {
    let Some(raw) = book.workbook.get(RESOURCES) else { return Ok(Vec::new()) };
    let entries: Option<Vec<Json>> = serde_json::from_str(raw.get())?;
    let read = |entry: Json| {
        let name = entry.get("name")?.as_str()?.into();
        let data = match entry.get("data")? {
            Json::String(text) if text.trim().is_empty() => Json::Null,
            Json::String(text) => serde_json::from_str(text).unwrap_or(Json::Bool(true)),
            data => data.clone(),
        };
        Some((name, data))
    };
    Ok(entries.unwrap_or_default().into_iter().filter_map(read).collect())
}
