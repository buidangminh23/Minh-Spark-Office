use crate::address::{self, Area};
use crate::error::ExcelError;
use crate::formula;
use crate::strings::Text;
use crate::xml::{self, broken, is_on, local_name, Element};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap};

pub const MOST_ROWS: u32 = 20_000;
pub const MOST_COLUMNS: u32 = 500;
const MOST_MERGES: usize = 100_000;
const PLAIN_PARTS: [&str; 20] = [
    "sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "mergeCells", "phoneticPr", "printOptions", "pageMargins", "pageSetup", "headerFooter",
    "rowBreaks", "colBreaks", "ignoredErrors", "smartTags", "hyperlinks", "autoFilter", "sortState",
];
const PLACED_PARTS: [&str; 5] = ["rowBreaks", "colBreaks", "ignoredErrors", "hyperlinks", "autoFilter"];
const CRITERIA: [&str; 6] = ["filters", "customFilters", "top10", "dynamicFilter", "colorFilter", "iconFilter"];

#[derive(Clone, Debug)]
pub enum Value {
    Number(f64),
    Text(Box<str>),
    Shared(usize),
    Rich(Box<Text>),
    Logical(bool),
    Error(Box<str>),
}

#[derive(Clone, Debug, Default)]
pub struct Cell {
    pub format: usize,
    pub value: Option<Value>,
    pub formula: Option<Box<str>>,
}

#[derive(Clone, Debug, Default)]
pub struct Row {
    pub height: Option<f64>,
    pub own_height: bool,
    pub hidden: bool,
    pub format: usize,
    pub cells: BTreeMap<u32, Cell>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Column {
    pub width: Option<f64>,
    pub hidden: bool,
    pub format: usize,
}

#[derive(Clone, Debug)]
pub struct Linked {
    pub reference: Box<str>,
    pub relation: Option<Box<str>>,
    pub location: Option<Box<str>>,
    pub tip: Option<Box<str>>,
    pub from_end: (usize, usize),
}

#[derive(Clone, Debug, Default)]
pub struct SheetData {
    pub rows: BTreeMap<u32, Row>,
    pub columns: Vec<Column>,
    pub tail: Option<Column>,
    pub merges: Vec<Area>,
    pub tab: Option<Element>,
    pub row_height: Option<f64>,
    pub column_width: Option<f64>,
    pub hides_empty_rows: bool,
    pub frozen: Option<(u32, u32)>,
    pub hides_gridlines: bool,
    pub zoom: Option<f64>,
    pub is_placed: bool,
    pub links: Vec<Linked>,
    pub link_list: Option<(usize, usize)>,
    pub filter: Option<Area>,
}

#[derive(Default)]
struct Reading {
    row: u32,
    column: u32,
    format: usize,
    kind: Box<str>,
    value: String,
    formula: String,
    share: Option<usize>,
    is_master: bool,
    is_array: bool,
    has_formula: bool,
    inline: Option<Text>,
}

struct Master {
    row: u32,
    column: u32,
    formula: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reach {
    Nothing,
    Value,
    Formula,
}

struct Parser<'a> {
    source: &'a str,
    sheet: SheetData,
    path: Vec<Box<str>>,
    row: u32,
    column: u32,
    cell: Option<Reading>,
    reach: Reach,
    inline_from: Option<usize>,
    masters: HashMap<usize, Master>,
    has_view: bool,
    views: usize,
}

fn number_in(text: &str) -> Option<f64> {
    text.trim().parse().ok().filter(|number: &f64| number.is_finite())
}

fn whole_in(text: &str) -> Option<usize> {
    text.trim().parse().ok()
}

fn boolean(text: &str) -> bool {
    text.trim() == "true" || number_in(text).is_some_and(|number| number != 0.0)
}

impl<'a> Parser<'a> {
    fn open(&mut self, name: &str, attrs: &[(Box<str>, Box<str>)], before: usize) -> Result<(), ExcelError> {
        let get = |key: &str| attrs.iter().find(|entry| &*entry.0 == key).map(|entry| &*entry.1);
        let on = |key: &str| get(key).is_some_and(is_on);
        if self.path.len() == 1 && !PLAIN_PARTS.contains(&name) {
            return Err(ExcelError::needs(name));
        }
        self.sheet.is_placed |= self.path.len() == 1 && PLACED_PARTS.contains(&name);
        match name {
            "row" => {
                self.row = match get("r") {
                    Some(row) => whole_in(row).and_then(|row| u32::try_from(row).ok()).filter(|row| (1..=address::MAX_ROWS).contains(row)).ok_or_else(|| broken("a row has no valid number"))?,
                    None => self.row + 1,
                };
                self.column = 0;
                if get("outlineLevel").and_then(number_in).is_some_and(|level| level > 0.0) {
                    return Err(ExcelError::needs("outlines"));
                }
                let row = self.sheet.rows.entry(self.row - 1).or_default();
                row.height = get("ht").and_then(number_in).filter(|height| *height > 0.0);
                row.own_height = on("customHeight");
                row.hidden = on("hidden");
                row.format = get("s").and_then(whole_in).unwrap_or_default();
            }
            "c" => {
                let (row, column) = match get("r") {
                    Some(place) => address::cell(place).ok_or_else(|| broken("a cell has no valid address"))?,
                    None => (self.row.saturating_sub(1), self.column),
                };
                if row + 1 != self.row {
                    return Err(broken("a cell lies outside its row"));
                }
                if get("vm").is_some() {
                    return Err(ExcelError::needs("rich values"));
                }
                self.column = column + 1;
                self.cell = Some(Reading { row, column, format: get("s").and_then(whole_in).unwrap_or_default(), kind: get("t").unwrap_or("n").into(), ..Reading::default() });
            }
            "v" => self.reach = Reach::Value,
            "f" => {
                self.reach = Reach::Formula;
                let Some(cell) = &mut self.cell else { return Ok(()) };
                cell.has_formula = true;
                match get("t") {
                    Some("shared") => {
                        cell.share = get("si").and_then(whole_in);
                        cell.is_master = get("ref").is_some();
                    }
                    Some("array") => {
                        if !get("ref").and_then(Area::parse).is_some_and(|area| area.is_single()) {
                            return Err(ExcelError::needs("array formulas"));
                        }
                        cell.is_array = true;
                    }
                    Some("dataTable") => return Err(ExcelError::needs("data tables")),
                    _ => {}
                }
            }
            "is" => self.inline_from = Some(before),
            "tabColor" => self.sheet.tab = Some(Element { name: name.into(), attrs: attrs.to_vec(), ..Element::default() }),
            "sheetFormatPr" => {
                self.sheet.row_height = get("defaultRowHeight").and_then(number_in).filter(|height| *height > 0.0);
                self.sheet.column_width = get("defaultColWidth").and_then(number_in).filter(|width| *width > 0.0);
                self.sheet.hides_empty_rows = on("zeroHeight");
            }
            "sheetView" => {
                self.views += 1;
                if self.views == 1 {
                    self.has_view = true;
                    self.sheet.hides_gridlines = matches!(get("showGridLines"), Some("0" | "false"));
                    self.sheet.zoom = Some(get("zoomScale").and_then(number_in).filter(|zoom| *zoom > 0.0).unwrap_or(100.0) / 100.0);
                    if on("showFormulas") {
                        return Err(ExcelError::needs("formulas shown in place of results"));
                    }
                }
            }
            "pane" if self.views == 1 && matches!(get("state"), Some("frozen" | "frozenSplit")) => {
                let split = |key: &str| get(key).and_then(number_in).map_or(0, |split| split.max(0.0) as u32);
                self.sheet.frozen = Some((split("ySplit"), split("xSplit"))).filter(|split| *split != (0, 0));
            }
            "col" => {
                let edge = |key: &str| get(key).and_then(whole_in).filter(|edge| (1..=address::MAX_COLUMNS as usize).contains(edge)).ok_or_else(|| broken("a column has no valid number"));
                let (first, last) = (edge("min")?, edge("max")?);
                if get("outlineLevel").and_then(number_in).is_some_and(|level| level > 0.0) {
                    return Err(ExcelError::needs("outlines"));
                }
                let column = Column { width: get("width").and_then(number_in).filter(|width| *width > 0.0), hidden: on("hidden"), format: get("style").and_then(whole_in).unwrap_or_default() };
                if self.sheet.columns.len() < last {
                    self.sheet.columns.resize(last, Column::default());
                }
                if first <= last {
                    self.sheet.columns[first - 1..last].fill(column);
                }
            }
            "mergeCell" => {
                let area = get("ref").and_then(Area::parse).ok_or_else(|| broken("a merged range has no valid address"))?;
                if self.sheet.merges.len() >= MOST_MERGES {
                    return Err(ExcelError::TooLarge);
                }
                if !area.is_single() {
                    self.sheet.merges.push(area);
                }
            }
            "hyperlinks" => self.sheet.link_list = Some((self.source.len() - before, 0)),
            "hyperlink" => {
                let relation = attrs.iter().find(|entry| entry.0.ends_with(":id")).map(|entry| entry.1.clone());
                let own = |key: &str| get(key).map(Into::into);
                let reference = get("ref").unwrap_or_default().into();
                self.sheet.links.push(Linked { reference, relation, location: own("location"), tip: own("tooltip"), from_end: (self.source.len() - before, 0) });
            }
            "autoFilter" => self.sheet.filter = Some(get("ref").and_then(Area::parse).ok_or_else(|| ExcelError::needs("a filter without a range"))?),
            name if CRITERIA.contains(&name) => return Err(ExcelError::needs("rows hidden by a filter")),
            _ => {}
        }
        Ok(())
    }

    fn close(&mut self, name: &str, after: usize) -> Result<(), ExcelError> {
        match name {
            "v" | "f" => self.reach = Reach::Nothing,
            "hyperlinks" => self.sheet.link_list.iter_mut().for_each(|list| list.1 = self.source.len() - after),
            "hyperlink" => self.sheet.links.last_mut().into_iter().for_each(|link| link.from_end.1 = self.source.len() - after),
            "is" => {
                let item = self.inline_from.take().map(|from| xml::parse(&self.source[from..after])).transpose()?;
                if let (Some(cell), Some(item)) = (&mut self.cell, item) {
                    cell.inline = Some(Text::read(&item));
                }
            }
            "c" => {
                if let Some(cell) = self.cell.take() {
                    self.keep(cell)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn formula_of(&mut self, cell: &Reading) -> Option<Box<str>> {
        let slave = cell.share.filter(|_| !cell.is_master && cell.formula.trim().is_empty());
        let formula = match slave {
            Some(share) => {
                let master = self.masters.get(&share)?;
                formula::shifted(&master.formula, i64::from(cell.row) - i64::from(master.row), i64::from(cell.column) - i64::from(master.column))
            }
            None => cell.formula.clone(),
        };
        if let Some(share) = cell.share.filter(|_| cell.is_master) {
            self.masters.insert(share, Master { row: cell.row, column: cell.column, formula: cell.formula.clone() });
        }
        (!formula.trim().is_empty()).then(|| format!("={}", formula::from_excel(&formula, cell.is_array)).into())
    }

    fn keep(&mut self, mut cell: Reading) -> Result<(), ExcelError> {
        let formula = if cell.has_formula { self.formula_of(&cell) } else { None };
        if cell.has_formula && formula.is_none() {
            return Err(ExcelError::needs("a formula that could not be read"));
        }
        let text = std::mem::take(&mut cell.value);
        let value = match (&*cell.kind, cell.inline.take()) {
            (_, Some(inline)) => Some(if inline.runs.is_empty() { Value::Text(inline.plain) } else { Value::Rich(Box::new(inline)) }),
            (_, None) if text.is_empty() => None,
            ("s", None) => Some(Value::Shared(whole_in(&text).ok_or_else(|| broken("a cell points at no shared text"))?)),
            ("str" | "inlineStr", None) => Some(Value::Text(crate::strings::unescaped(&text).into())),
            ("b", None) => Some(Value::Logical(boolean(&text))),
            ("e", None) => Some(Value::Error(text.trim().into())),
            ("d", None) => return Err(ExcelError::needs("dates stored as text")),
            (_, None) => Some(Value::Number(number_in(&text).ok_or_else(|| broken("a cell holds no valid number"))?)),
        };
        if value.is_none() && formula.is_none() && cell.format == 0 {
            return Ok(());
        }
        let is_filled = value.is_some() || formula.is_some();
        if cell.row >= MOST_ROWS || cell.column >= MOST_COLUMNS {
            return if is_filled { Err(ExcelError::needs("more rows or columns than this window keeps")) } else { Ok(()) };
        }
        self.sheet.rows.entry(cell.row).or_default().cells.insert(cell.column, Cell { format: cell.format, value, formula });
        Ok(())
    }

    fn say(&mut self, text: &str) {
        let Some(cell) = &mut self.cell else { return };
        match self.reach {
            Reach::Value => cell.value.push_str(text),
            Reach::Formula => cell.formula.push_str(text),
            Reach::Nothing => {}
        }
    }
}

fn check_merges(merges: &[Area]) -> Result<(), ExcelError> {
    let mut taken: HashMap<u32, Vec<(u32, u32)>> = HashMap::new();
    for area in merges {
        if area.bottom >= MOST_ROWS || area.right >= MOST_COLUMNS {
            return Err(ExcelError::needs("a merged range beyond the rows or columns this window keeps"));
        }
        for row in area.top..=area.bottom {
            let spans = taken.entry(row).or_default();
            if spans.iter().any(|(left, right)| area.left <= *right && *left <= area.right) {
                return Err(ExcelError::needs("overlapping merged ranges"));
            }
            spans.push((area.left, area.right));
        }
    }
    Ok(())
}

pub fn read(source: &str) -> Result<SheetData, ExcelError> {
    let mut reader = Reader::from_str(source);
    let mut parser = Parser {
        source,
        sheet: SheetData::default(),
        path: Vec::new(),
        row: 0,
        column: 0,
        cell: None,
        reach: Reach::Nothing,
        inline_from: None,
        masters: HashMap::new(),
        has_view: false,
        views: 0,
    };
    let mut attrs = Vec::new();
    loop {
        let before = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(broken)?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                attrs.clear();
                xml::attributes(tag, |name, value| attrs.push((name.into(), value.into())))?;
                let qualified = tag.name();
                let name = local_name(qualified.as_ref());
                parser.open(name, &attrs, before)?;
                if matches!(event, Event::Empty(_)) {
                    parser.close(name, reader.buffer_position() as usize)?;
                } else {
                    parser.path.push(name.into());
                }
            }
            Event::End(tag) => {
                parser.close(local_name(tag.name().as_ref()), reader.buffer_position() as usize)?;
                parser.path.pop();
            }
            Event::Text(text) => parser.say(&text),
            Event::CData(text) => parser.say(&text),
            Event::GeneralRef(entity) => {
                let mut letters = String::new();
                xml::say_entity(&entity, &mut letters)?;
                parser.say(&letters);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let mut sheet = parser.sheet;
    check_merges(&sheet.merges)?;
    if sheet.columns.len() == address::MAX_COLUMNS as usize {
        sheet.tail = sheet.columns.last().copied();
        let same = |column: &Column| sheet.tail.is_some_and(|tail| tail.width == column.width && tail.hidden == column.hidden);
        let extent = sheet.columns.iter().rposition(|column| !same(column)).map_or(0, |last| last + 1);
        let styled = MOST_COLUMNS as usize;
        sheet.columns.truncate(extent.max(styled));
        sheet.columns.shrink_to_fit();
    }
    Ok(sheet)
}
