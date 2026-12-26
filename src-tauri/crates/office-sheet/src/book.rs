use crate::address::Area;
use crate::cell::{Cell, StyleRef};
use crate::error::SheetError;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::value::{to_raw_value, RawValue};
use serde_json::{Map, Value as Json};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

pub const DEFAULT_COLUMN_WIDTH: f64 = 88.0;
pub const DEFAULT_ROW_HEIGHT: f64 = 24.0;
const DEFAULT_ROWS: u32 = 1000;
const DEFAULT_COLUMNS: u32 = 26;
const NEW_COLUMN_WIDTH: f64 = 96.0;
const STYLE_ID_LENGTH: usize = 8;

pub type Raw = BTreeMap<String, Box<RawValue>>;
const DEFAULT_STYLE: &str = "defaultStyle";

pub type SheetId = Arc<str>;
pub type Style = Map<String, Json>;

fn whole_or_real<S: serde::Serializer>(size: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    size.map(crate::cell::Value::Number).serialize(serializer)
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Line {
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "whole_or_real")]
    pub h: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "whole_or_real")]
    pub w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hd: Option<Json>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ia: Option<Json>,
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "whole_or_real")]
    pub ah: Option<f64>,
    #[serde(flatten)]
    pub rest: Map<String, Json>,
}

pub fn is_set(flag: Option<&Json>) -> bool {
    flag.is_some_and(|flag| flag.as_bool().unwrap_or_else(|| flag.as_f64().is_some_and(|number| number != 0.0)))
}

impl Line {
    pub fn hidden(&self) -> bool {
        is_set(self.hd.as_ref())
    }

    pub fn has_fixed_height(&self) -> bool {
        let automatic = self.ia.as_ref().map(|flag| is_set(Some(flag)));
        automatic == Some(false) || (self.h.is_some() && automatic != Some(true) && self.ah.is_none())
    }

    pub fn row_height(&self, default: f64) -> f64 {
        if is_set(self.ia.as_ref()) { self.ah.or(self.h) } else { self.h.or(self.ah) }.unwrap_or(default)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Freeze {
    pub x_split: i32,
    pub y_split: i32,
    pub start_row: i32,
    pub start_column: i32,
}

#[derive(Clone, Debug)]
pub struct Sheet {
    pub id: SheetId,
    pub name: Arc<str>,
    pub row_count: u32,
    pub column_count: u32,
    pub default_width: f64,
    pub default_height: f64,
    pub cells: BTreeMap<u32, BTreeMap<u32, Cell>>,
    pub rows: BTreeMap<u32, Line>,
    pub columns: BTreeMap<u32, Line>,
    pub merges: Vec<Area>,
    pub freeze: Option<Freeze>,
    pub hidden: bool,
    pub gridlines: bool,
    pub tab_color: Option<Arc<str>>,
    pub rest: Raw,
}

fn take<T: DeserializeOwned>(raw: &mut Raw, key: &str) -> Result<Option<T>, SheetError> {
    raw.remove(key).map(|json| serde_json::from_str::<Option<T>>(json.get()).map_err(|error| SheetError::Content(format!("{key}: {error}")))).transpose().map(Option::flatten)
}

fn put<T: Serialize + ?Sized>(raw: &mut Raw, key: &str, value: &T) -> Result<(), SheetError> {
    raw.insert(key.to_owned(), to_raw_value(value)?);
    Ok(())
}

impl Sheet {
    pub fn new(name: &str) -> Self {
        Self {
            id: format!("sheet-{}", uuid::Uuid::new_v4().simple()).into(),
            name: name.into(),
            row_count: DEFAULT_ROWS,
            column_count: DEFAULT_COLUMNS,
            default_width: NEW_COLUMN_WIDTH,
            default_height: DEFAULT_ROW_HEIGHT,
            cells: BTreeMap::new(),
            rows: BTreeMap::new(),
            columns: BTreeMap::new(),
            merges: Vec::new(),
            freeze: None,
            hidden: false,
            gridlines: true,
            tab_color: None,
            rest: Raw::new(),
        }
    }

    fn read(id: &str, json: &RawValue) -> Result<Self, SheetError> {
        let mut raw: Raw = serde_json::from_str(json.get())?;
        let count = |number: Option<f64>, default: u32| number.map_or(default, |number| number.max(1.0) as u32);
        raw.remove("id");
        Ok(Self {
            id: id.into(),
            name: take::<String>(&mut raw, "name")?.unwrap_or_default().into(),
            row_count: count(take(&mut raw, "rowCount")?, DEFAULT_ROWS),
            column_count: count(take(&mut raw, "columnCount")?, DEFAULT_COLUMNS),
            default_width: take(&mut raw, "defaultColumnWidth")?.unwrap_or(DEFAULT_COLUMN_WIDTH),
            default_height: take(&mut raw, "defaultRowHeight")?.unwrap_or(DEFAULT_ROW_HEIGHT),
            cells: read_cells(&mut raw)?,
            rows: take(&mut raw, "rowData")?.unwrap_or_default(),
            columns: take(&mut raw, "columnData")?.unwrap_or_default(),
            merges: take(&mut raw, "mergeData")?.unwrap_or_default(),
            freeze: take(&mut raw, "freeze")?,
            hidden: is_set(take::<Json>(&mut raw, "hidden")?.as_ref()),
            gridlines: take::<Json>(&mut raw, "showGridlines")?.is_none_or(|shown| is_set(Some(&shown))),
            tab_color: take::<String>(&mut raw, "tabColor")?.filter(|color| !color.is_empty()).map(Into::into),
            rest: raw,
        })
    }

    fn write(&self) -> Result<Raw, SheetError> {
        let mut raw = self.rest.clone();
        put(&mut raw, "id", self.id.as_ref())?;
        put(&mut raw, "name", self.name.as_ref())?;
        put(&mut raw, "rowCount", &self.row_count)?;
        put(&mut raw, "columnCount", &self.column_count)?;
        put(&mut raw, "defaultColumnWidth", &self.default_width)?;
        put(&mut raw, "defaultRowHeight", &self.default_height)?;
        put(&mut raw, "cellData", &self.cells)?;
        put(&mut raw, "rowData", &self.rows)?;
        put(&mut raw, "columnData", &self.columns)?;
        put(&mut raw, "mergeData", &self.merges)?;
        put(&mut raw, "hidden", &u8::from(self.hidden))?;
        put(&mut raw, "showGridlines", &u8::from(self.gridlines))?;
        put(&mut raw, "tabColor", self.tab_color.as_deref().unwrap_or_default())?;
        if let Some(freeze) = &self.freeze {
            put(&mut raw, "freeze", freeze)?;
        }
        Ok(raw)
    }

    pub fn cell(&self, row: u32, column: u32) -> Option<&Cell> {
        self.cells.get(&row)?.get(&column)
    }

    pub fn put_cell(&mut self, row: u32, column: u32, cell: Option<Cell>) -> Option<Cell> {
        match cell.filter(|cell| !cell.is_blank()) {
            Some(cell) => {
                self.row_count = self.row_count.max(row + 1);
                self.column_count = self.column_count.max(column + 1);
                self.cells.entry(row).or_default().insert(column, cell)
            }
            None => {
                let cells = self.cells.get_mut(&row)?;
                let old = cells.remove(&column);
                if cells.is_empty() {
                    self.cells.remove(&row);
                }
                old
            }
        }
    }

    pub fn merge_at(&self, row: u32, column: u32) -> Option<Area> {
        self.merges.iter().copied().find(|area| area.contains(row, column))
    }

    pub fn frozen(&self) -> (u32, u32) {
        self.freeze.map_or((0, 0), |freeze| (freeze.y_split.max(0) as u32, freeze.x_split.max(0) as u32))
    }

    pub fn used(&self) -> Option<Area> {
        let filled = |cell: &Cell| !cell.value.is_empty() || cell.is_formula();
        let mut used: Option<Area> = None;
        for (&row, cells) in &self.cells {
            let mut columns = cells.iter().filter(|(_, cell)| filled(cell)).map(|(&column, _)| column);
            let Some(first) = columns.next() else { continue };
            let line = Area::new(row, first, row, columns.next_back().unwrap_or(first));
            used = Some(used.map_or(line, |used| used.union(&line)));
        }
        used
    }
}

fn read_cells(raw: &mut Raw) -> Result<BTreeMap<u32, BTreeMap<u32, Cell>>, SheetError> {
    let rows: BTreeMap<u32, Option<BTreeMap<u32, Cell>>> = take(raw, "cellData")?.unwrap_or_default();
    Ok(rows.into_iter().filter_map(|(row, cells)| Some((row, cells?))).collect())
}

pub struct Book {
    pub order: Vec<SheetId>,
    pub sheets: HashMap<SheetId, Sheet>,
    pub styles: BTreeMap<Arc<str>, Arc<Style>>,
    style_ids: HashMap<String, Arc<str>>,
    pub workbook: Raw,
    pub content: Raw,
}

impl Book {
    pub fn new(name: &str) -> Result<Self, SheetError> {
        let sheet = Sheet::new("Trang tính 1");
        let mut workbook = Raw::new();
        put(&mut workbook, "id", &format!("wb-{}", uuid::Uuid::new_v4().simple()))?;
        put(&mut workbook, "name", name)?;
        put(&mut workbook, "appVersion", "0.1.0")?;
        put(&mut workbook, "locale", "viVN")?;
        let mut content = Raw::new();
        put(&mut content, "kind", "sheet")?;
        Ok(Self { order: vec![sheet.id.clone()], sheets: HashMap::from([(sheet.id.clone(), sheet)]), styles: BTreeMap::new(), style_ids: HashMap::new(), workbook, content })
    }

    pub fn read(bytes: &[u8]) -> Result<Self, SheetError> {
        let mut content: Raw = serde_json::from_slice(bytes)?;
        let kind: Option<String> = take(&mut content, "kind")?;
        if kind.as_deref() != Some("sheet") {
            return Err(SheetError::Content("not a spreadsheet".to_owned()));
        }
        put(&mut content, "kind", "sheet")?;
        let mut workbook: Raw = take(&mut content, "workbook")?.ok_or_else(|| SheetError::Content("no workbook".to_owned()))?;
        let raw: BTreeMap<String, Box<RawValue>> = take(&mut workbook, "sheets")?.unwrap_or_default();
        let sheets = raw.iter().map(|(id, json)| Ok((id.as_str().into(), Sheet::read(id, json)?))).collect::<Result<HashMap<SheetId, Sheet>, SheetError>>()?;
        let mut order: Vec<SheetId> = take::<Vec<String>>(&mut workbook, "sheetOrder")?.unwrap_or_default().into_iter().map(Into::into).collect();
        order.retain(|id| sheets.contains_key(id));
        let mut missing: Vec<_> = sheets.keys().filter(|id| !order.contains(id)).cloned().collect();
        missing.sort();
        order.append(&mut missing);
        if order.is_empty() {
            return Err(SheetError::Content("no sheets".to_owned()));
        }
        let styles: BTreeMap<String, Option<Style>> = take(&mut workbook, "styles")?.unwrap_or_default();
        let styles: BTreeMap<Arc<str>, Arc<Style>> = styles.into_iter().filter_map(|(id, style)| Some((id.into(), style?.into()))).collect();
        let style_ids = styles.iter().map(|(id, style)| (fingerprint(style), id.clone())).collect();
        Ok(Self { order, sheets, styles, style_ids, workbook, content })
    }

    pub fn write(&self) -> Result<Vec<u8>, SheetError> {
        let mut workbook = self.workbook.clone();
        put(&mut workbook, "sheetOrder", &self.order.iter().map(AsRef::as_ref).collect::<Vec<&str>>())?;
        put(&mut workbook, "styles", &self.styles.iter().map(|(id, style)| (id.as_ref(), style.as_ref())).collect::<BTreeMap<&str, &Style>>())?;
        let sheets = self.sheets.iter().map(|(id, sheet)| Ok((id.as_ref(), sheet.write()?))).collect::<Result<BTreeMap<&str, Raw>, SheetError>>()?;
        put(&mut workbook, "sheets", &sheets)?;
        drop(sheets);
        let mut content: BTreeMap<&str, &RawValue> = self.content.iter().map(|(key, json)| (key.as_str(), json.as_ref())).collect();
        let workbook = to_raw_value(&workbook)?;
        content.insert("workbook", &workbook);
        Ok(serde_json::to_vec(&content)?)
    }

    pub fn base_style(&self, sheet: &str) -> Style {
        let own = self.sheets.get(sheet).and_then(|sheet| sheet.rest.get(DEFAULT_STYLE));
        match own.or_else(|| self.workbook.get(DEFAULT_STYLE)).and_then(|raw| serde_json::from_str(raw.get()).ok()) {
            Some(Json::Object(style)) => style,
            Some(Json::String(id)) => self.styles.get(id.as_str()).map(|style| Style::clone(style)).unwrap_or_default(),
            _ => Style::new(),
        }
    }

    pub fn sheet(&self, id: &str) -> Result<&Sheet, SheetError> {
        self.sheets.get(id).ok_or(SheetError::NoSheet)
    }

    pub fn sheet_mut(&mut self, id: &str) -> Result<&mut Sheet, SheetError> {
        self.sheets.get_mut(id).ok_or(SheetError::NoSheet)
    }

    pub fn sheet_named(&self, name: &str) -> Option<&Sheet> {
        let name = name.to_lowercase();
        self.sheets.values().find(|sheet| sheet.name.to_lowercase() == name)
    }

    pub fn uses_vietnamese_numbers(&self) -> bool {
        self.workbook.get("locale").is_none_or(|locale| locale.get() != "\"enUS\"")
    }

    pub fn style<'a>(&'a self, style: &'a StyleRef) -> Option<&'a Style> {
        match style {
            StyleRef::None => None,
            StyleRef::Named(id) => self.styles.get(id).map(AsRef::as_ref),
            StyleRef::Inline(style) => Some(style),
        }
    }

    pub fn intern(&mut self, style: Style) -> StyleRef {
        if style.is_empty() {
            return StyleRef::None;
        }
        let key = fingerprint(&style);
        if let Some(id) = self.style_ids.get(&key) {
            return StyleRef::Named(id.clone());
        }
        let mut id: Arc<str> = uuid::Uuid::new_v4().simple().to_string()[..STYLE_ID_LENGTH].into();
        while self.styles.contains_key(&id) {
            id = uuid::Uuid::new_v4().simple().to_string()[..STYLE_ID_LENGTH].into();
        }
        self.styles.insert(id.clone(), style.into());
        self.style_ids.insert(key, id.clone());
        StyleRef::Named(id)
    }
}

fn fingerprint(style: &Style) -> String {
    serde_json::to_string(style).unwrap_or_default()
}
