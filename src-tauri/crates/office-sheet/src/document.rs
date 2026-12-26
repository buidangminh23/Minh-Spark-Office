use crate::address::Area;
use crate::book::{Book, Freeze, Line, Sheet, SheetId, Style};
use crate::calc::{Calc, Place, SavedResults, RESOURCES};
use crate::cell::{Cell, StyleRef, Value};
use crate::error::SheetError;
use crate::format::{self, Shown, TEXT_PATTERN};
use crate::formula::{self, Axis};
use crate::input::{self, Typed};
use crate::layers;
use crate::support::{self, Missing};
use serde_json::value::RawValue;
use serde_json::{json, Value as Json};
use std::collections::HashMap;
use std::sync::Arc;

const MOST_UNDO_STEPS: usize = 100;
const MOST_UNDO_CHANGES: usize = 2_000_000;

pub enum Change {
    Cell(SheetId, u32, u32, Option<Cell>),
    Line(SheetId, Axis, u32, Option<Line>),
    Merges(SheetId, Vec<Area>),
    Freeze(SheetId, Option<Freeze>),
    Gridlines(SheetId, bool),
    TabColor(SheetId, Option<Arc<str>>),
    Hidden(SheetId, bool),
    Size(SheetId, u32, u32),
    Sheet(SheetId, Option<Box<Sheet>>),
    Order(Vec<SheetId>),
    Resources(Option<Box<RawValue>>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Focus {
    pub sheet: SheetId,
    pub area: Area,
}

struct Step {
    changes: Vec<Change>,
    focus: Focus,
}

pub struct Document {
    pub(crate) book: Book,
    calc: Calc,
    undone: Vec<Step>,
    done: Vec<Step>,
    revision: u64,
    saved: u64,
    grouping: usize,
}

pub enum Opened {
    Ready(Box<Document>),
    NeedsFullEditor(Vec<Missing>),
}

impl Document {
    pub fn new(name: &str) -> Result<Self, SheetError> {
        Ok(Self::with(Book::new(name)?))
    }

    fn with(book: Book) -> Self {
        Self { book, calc: Calc::default(), undone: Vec::new(), done: Vec::new(), revision: 0, saved: 0, grouping: 0 }
    }

    pub fn open(bytes: &[u8]) -> Result<Opened, SheetError> {
        let book = Book::read(bytes)?;
        let missing = support::missing(&book)?;
        if !missing.is_empty() {
            return Ok(Opened::NeedsFullEditor(missing));
        }
        let mut document = Self::with(book);
        layers::name_line_styles(&mut document.book);
        expand_shared_formulas(&mut document.book);
        let saved = SavedResults::of(&document.book);
        if document.calc.rebuild(&mut document.book).is_err() || saved.first_lost(&document.book).is_some() {
            return Ok(Opened::NeedsFullEditor(vec![Missing::Functions]));
        }
        Ok(Opened::Ready(Box::new(document)))
    }

    pub fn bytes(&self) -> Result<Vec<u8>, SheetError> {
        self.book.write()
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn is_changed(&self) -> bool {
        self.revision != self.saved
    }

    pub fn mark_saved(&mut self, revision: u64) {
        self.saved = revision;
    }

    pub fn mark_unsaved(&mut self) {
        self.saved = u64::MAX;
    }

    pub fn as_one<T>(&mut self, work: impl FnOnce(&mut Self) -> Result<T, SheetError>) -> Result<T, SheetError> {
        let start = self.done.len();
        self.grouping += 1;
        let outcome = work(self);
        self.grouping -= 1;
        if self.done.len() > start + 1 {
            let steps = self.done.split_off(start);
            let focus = steps[0].focus.clone();
            self.done.push(Step { changes: steps.into_iter().flat_map(|step| step.changes).collect(), focus });
        }
        self.trim_history();
        outcome
    }

    pub fn sheets(&self) -> impl Iterator<Item = &Sheet> {
        self.book.order.iter().filter_map(|id| self.book.sheets.get(id))
    }

    pub fn sheet(&self, id: &str) -> Result<&Sheet, SheetError> {
        self.book.sheet(id)
    }

    pub fn uses_vietnamese_numbers(&self) -> bool {
        self.book.uses_vietnamese_numbers()
    }

    pub fn base_style(&self, sheet: &str) -> Style {
        self.book.base_style(sheet)
    }

    pub fn style_of<'a>(&'a self, cell: Option<&'a Cell>) -> Option<&'a Style> {
        self.book.style(&cell?.style)
    }

    pub fn value_at(&self, sheet: &SheetId, row: u32, column: u32) -> Value {
        let cell = self.book.sheets.get(sheet).and_then(|sheet| sheet.cell(row, column));
        match cell.map(Cell::shown_value) {
            Some(value) if !value.is_empty() => value,
            _ => self.calc.spill(&(sheet.clone(), row, column)).cloned().unwrap_or_default(),
        }
    }

    pub fn shown_at(&self, sheet: &SheetId, row: u32, column: u32) -> Shown {
        format::show(&self.value_at(sheet, row, column), self.pattern_at(sheet, row, column), self.uses_vietnamese_numbers())
    }

    pub fn editable_at(&self, sheet: &SheetId, row: u32, column: u32) -> String {
        let Some(cell) = self.book.sheets.get(sheet).and_then(|sheet| sheet.cell(row, column)) else { return String::new() };
        if let Some(formula) = &cell.formula {
            return formula.to_string();
        }
        let text = format::editable(&cell.shown_value(), self.pattern_at(sheet, row, column), self.uses_vietnamese_numbers());
        if cell.is_forced_text() { format!("'{text}") } else { text }
    }

    pub fn spill_areas(&self, sheet: &str) -> Vec<Area> {
        self.calc.spill_areas(sheet)
    }

    pub fn can_undo(&self) -> bool {
        !self.done.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.undone.is_empty()
    }

    pub fn undo(&mut self) -> Result<Option<Focus>, SheetError> {
        let Some(step) = self.done.pop() else { return Ok(None) };
        let (step, focus) = self.reverse(step)?;
        self.undone.push(step);
        Ok(Some(focus))
    }

    pub fn redo(&mut self) -> Result<Option<Focus>, SheetError> {
        let Some(step) = self.undone.pop() else { return Ok(None) };
        let (step, focus) = self.reverse(step)?;
        self.done.push(step);
        Ok(Some(focus))
    }

    fn reverse(&mut self, step: Step) -> Result<(Step, Focus), SheetError> {
        let focus = step.focus.clone();
        match self.swap_all(step.changes.into_iter().rev().collect()) {
            Ok(changes) => Ok((Step { changes, focus: step.focus }, focus)),
            Err(error) => {
                self.done.clear();
                self.undone.clear();
                Err(error)
            }
        }
    }

    pub fn apply(&mut self, focus: Focus, changes: Vec<Change>) -> Result<(), SheetError> {
        if changes.is_empty() {
            return Ok(());
        }
        let changes = self.swap_all(changes)?;
        self.undone.clear();
        self.done.push(Step { changes, focus });
        self.trim_history();
        Ok(())
    }

    fn trim_history(&mut self) {
        if self.grouping > 0 {
            return;
        }
        let mut kept = 0;
        let mut weight = 0;
        for step in self.done.iter().rev() {
            weight += step.changes.iter().map(Change::weight).sum::<usize>();
            if kept == MOST_UNDO_STEPS || (kept > 0 && weight > MOST_UNDO_CHANGES) {
                break;
            }
            kept += 1;
        }
        self.done.drain(..self.done.len() - kept);
    }

    fn swap_all(&mut self, changes: Vec<Change>) -> Result<Vec<Change>, SheetError> {
        let mut places = Vec::new();
        let mut rebuild = false;
        let mut undo = Vec::with_capacity(changes.len());
        for change in changes {
            rebuild |= matches!(change, Change::Sheet(..) | Change::Order(_) | Change::Resources(_));
            match self.swap(change) {
                Ok(old) => {
                    places.extend(self.recalculated(&old));
                    undo.push(old);
                }
                Err(error) => return self.put_back(undo, error),
            }
        }
        let outcome = if rebuild {
            self.calc.rebuild(&mut self.book)
        } else if places.is_empty() {
            Ok(())
        } else {
            self.calc.update(&mut self.book, &places)
        };
        if let Err(error) = outcome {
            return self.put_back(undo, error);
        }
        self.revision += 1;
        Ok(undo)
    }

    fn put_back(&mut self, undo: Vec<Change>, error: SheetError) -> Result<Vec<Change>, SheetError> {
        for change in undo.into_iter().rev() {
            self.swap(change)?;
        }
        self.calc.rebuild(&mut self.book)?;
        Err(error)
    }

    fn recalculated(&self, old: &Change) -> Option<Place> {
        let Change::Cell(id, row, column, old) = old else { return None };
        let new = self.book.sheets.get(id).and_then(|sheet| sheet.cell(*row, *column));
        let content = |cell: Option<&Cell>| cell.map(|cell| (cell.shown_value(), cell.formula.clone())).filter(|(value, formula)| !value.is_empty() || formula.is_some());
        (content(old.as_ref()) != content(new)).then(|| (id.clone(), *row, *column))
    }

    fn swap(&mut self, change: Change) -> Result<Change, SheetError> {
        let book = &mut self.book;
        Ok(match change {
            Change::Cell(id, row, column, cell) => {
                let old = book.sheet_mut(&id)?.put_cell(row, column, cell);
                Change::Cell(id, row, column, old)
            }
            Change::Line(id, axis, index, line) => {
                let sheet = book.sheet_mut(&id)?;
                let lines = if axis == Axis::Rows { &mut sheet.rows } else { &mut sheet.columns };
                let old = match line {
                    Some(line) => lines.insert(index, line),
                    None => lines.remove(&index),
                };
                Change::Line(id, axis, index, old)
            }
            Change::Merges(id, merges) => {
                let old = std::mem::replace(&mut book.sheet_mut(&id)?.merges, merges);
                Change::Merges(id, old)
            }
            Change::Freeze(id, freeze) => {
                let old = std::mem::replace(&mut book.sheet_mut(&id)?.freeze, freeze);
                Change::Freeze(id, old)
            }
            Change::Gridlines(id, shown) => {
                let old = std::mem::replace(&mut book.sheet_mut(&id)?.gridlines, shown);
                Change::Gridlines(id, old)
            }
            Change::TabColor(id, color) => {
                let old = std::mem::replace(&mut book.sheet_mut(&id)?.tab_color, color);
                Change::TabColor(id, old)
            }
            Change::Hidden(id, hidden) => {
                let old = std::mem::replace(&mut book.sheet_mut(&id)?.hidden, hidden);
                Change::Hidden(id, old)
            }
            Change::Size(id, rows, columns) => {
                let sheet = book.sheet_mut(&id)?;
                let old = (std::mem::replace(&mut sheet.row_count, rows), std::mem::replace(&mut sheet.column_count, columns));
                Change::Size(id, old.0, old.1)
            }
            Change::Sheet(id, sheet) => {
                let old = match sheet {
                    Some(sheet) => book.sheets.insert(id.clone(), *sheet),
                    None => book.sheets.remove(&id),
                };
                Change::Sheet(id, old.map(Box::new))
            }
            Change::Order(order) => Change::Order(std::mem::replace(&mut book.order, order)),
            Change::Resources(resources) => Change::Resources(match resources {
                Some(resources) => book.workbook.insert(RESOURCES.to_owned(), resources),
                None => book.workbook.remove(RESOURCES),
            }),
        })
    }

    pub fn type_text(&mut self, sheet: &SheetId, row: u32, column: u32, text: &str) -> Result<(), SheetError> {
        self.type_all(sheet, Area::cell(row, column), vec![(row, column, text.to_owned())])
    }

    pub fn type_all(&mut self, sheet: &SheetId, area: Area, texts: Vec<(u32, u32, String)>) -> Result<(), SheetError> {
        let vietnamese = self.uses_vietnamese_numbers();
        let mut changes = Vec::with_capacity(texts.len());
        for (row, column, text) in texts {
            let old = self.book.sheet(sheet)?.cell(row, column).cloned();
            let pattern = self.pattern_at(sheet, row, column).map(str::to_owned);
            let typed = input::parse(&text, vietnamese, pattern.as_deref() == Some(TEXT_PATTERN));
            let typed = if pattern.as_deref().is_some_and(format::is_percent) { as_percent(typed) } else { typed };
            let cell = self.typed_cell(old, typed, format::is_general(pattern.as_deref()));
            changes.push(Change::Cell(sheet.clone(), row, column, Some(cell)));
        }
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }

    pub fn put_values(&mut self, sheet: &SheetId, area: Area, values: Vec<(u32, u32, Value)>, like: &StyleRef) -> Result<(), SheetError> {
        let mut changes = Vec::with_capacity(values.len());
        for (row, column, value) in values {
            let mut cell = self.book.sheet(sheet)?.cell(row, column).cloned().unwrap_or_default();
            cell.replace_content(value, None);
            if cell.style == StyleRef::None {
                cell.style = like.clone();
            }
            changes.push(Change::Cell(sheet.clone(), row, column, Some(cell)));
        }
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }

    pub(crate) fn typed_cell(&mut self, old: Option<Cell>, typed: Typed, takes_pattern: bool) -> Cell {
        let mut cell = old.unwrap_or_default();
        let linked = cell.link().is_some().then(|| cell.rich_text().cloned()).flatten();
        match &typed.value {
            Value::Text(text) if typed.forced_text => cell.force_text(text),
            value => cell.replace_content(value.clone(), typed.formula.as_deref().map(Into::into)),
        }
        if let Some(linked) = linked {
            cell.keep_link(linked);
        }
        if let Some(pattern) = typed.pattern.filter(|_| takes_pattern) {
            let mut style = self.book.style(&cell.style).cloned().unwrap_or_default();
            style.insert("n".to_owned(), json!({ "pattern": pattern }));
            cell.style = self.book.intern(style);
        }
        cell
    }

    pub fn clear(&mut self, sheet: &SheetId, area: Area) -> Result<(), SheetError> {
        let changes = self.existing(sheet, area)?.into_iter().filter(|(_, _, cell)| !cell.value.is_empty() || cell.is_formula()).map(|(row, column, mut cell)| {
            cell.clear_content();
            Change::Cell(sheet.clone(), row, column, Some(cell))
        });
        let changes = changes.collect();
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }

    pub fn existing(&self, sheet: &str, area: Area) -> Result<Vec<(u32, u32, Cell)>, SheetError> {
        let rows = self.book.sheet(sheet)?.cells.range(area.top..=area.bottom);
        Ok(rows.flat_map(|(&row, cells)| cells.range(area.left..=area.right).map(move |(&column, cell)| (row, column, cell.clone()))).collect())
    }

    pub fn restyle(&mut self, sheet: &SheetId, area: Area, change: impl Fn(u32, u32, &mut Style)) -> Result<(), SheetError> {
        let mut changes = Vec::new();
        for (row, column) in area.cells() {
            let mut cell = self.book.sheet(sheet)?.cell(row, column).cloned().unwrap_or_default();
            let mut style = self.whole_style(sheet, row, column, &cell.style);
            let before = style.clone();
            change(row, column, &mut style);
            style.retain(|_, value| !value.is_null());
            cell.follow_font(&before, &style);
            let next = self.settled_style(sheet, row, column, style);
            if next != cell.style {
                cell.style = next;
                changes.push(Change::Cell(sheet.clone(), row, column, Some(cell)));
            }
        }
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }
}

impl Change {
    fn weight(&self) -> usize {
        match self {
            Self::Sheet(_, Some(sheet)) => sheet.cells.values().map(std::collections::BTreeMap::len).sum(),
            _ => 1,
        }
    }
}

fn as_percent(typed: Typed) -> Typed {
    match typed.value {
        Value::Number(number) if typed.pattern.is_none() && typed.formula.is_none() && number.abs() >= 1.0 => Typed { value: Value::Number(number / 100.0), ..typed },
        _ => typed,
    }
}

fn expand_shared_formulas(book: &mut Book) {
    for sheet in book.sheets.values_mut() {
        let mut origins: HashMap<Arc<str>, (u32, u32, Arc<str>)> = HashMap::new();
        for (&row, cells) in &sheet.cells {
            for (&column, cell) in cells {
                if let (Some(shared), Some(formula)) = (&cell.shared, &cell.formula) {
                    origins.entry(shared.clone()).or_insert_with(|| (row, column, formula.clone()));
                }
            }
        }
        for (&row, cells) in &mut sheet.cells {
            for (&column, cell) in cells {
                let Some(shared) = cell.shared.take() else { continue };
                if let (None, Some((top, left, formula))) = (&cell.formula, origins.get(&shared)) {
                    cell.formula = Some(formula::shifted(formula, i64::from(row) - i64::from(*top), i64::from(column) - i64::from(*left)).into());
                }
            }
        }
    }
}

pub fn flag(style: Option<&Style>, key: &str) -> bool {
    let Some(value) = style.and_then(|style| style.get(key)) else { return false };
    let value = value.get("s").unwrap_or(value);
    value.as_f64().map_or_else(|| value.as_bool() == Some(true), |number| number != 0.0)
}

pub fn set_flag(style: &mut Style, key: &str, on: bool) {
    let decorated = matches!(key, "ul" | "st");
    let value = if decorated { json!({ "s": u8::from(on) }) } else { json!(u8::from(on)) };
    style.insert(key.to_owned(), if on { value } else { Json::Null });
}
