use crate::address::{Area, MAX_COLUMNS, MAX_ROWS};
use crate::book::{Freeze, Line, Sheet, SheetId};
use crate::cell::Cell;
use crate::document::{Change, Document, Focus};
use crate::error::SheetError;
use crate::calc::rewritten_resources;
use crate::filter;
use crate::formula::{renamed, without_sheet, Axis, Structure};
use serde_json::{json, Map, Value as Json};
use std::collections::BTreeMap;
use std::sync::Arc;

const LONGEST_NAME: usize = 31;
const FORBIDDEN_IN_NAMES: [char; 7] = ['\\', '/', '?', '*', '[', ']', ':'];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NameProblem {
    Empty,
    TooLong,
    Letters,
    Taken,
}

fn moved_keys<T>(lines: BTreeMap<u32, T>, structure: &Structure) -> BTreeMap<u32, T> {
    lines.into_iter().filter_map(|(index, line)| Some((structure.moved(index)?, line))).collect()
}

fn moved_merge(merge: Area, structure: &Structure) -> Option<Area> {
    let moved = match structure.axis {
        Axis::Rows => {
            let (top, bottom) = structure.moved_span(merge.top, merge.bottom)?;
            Area { top, bottom, ..merge }
        }
        Axis::Columns => {
            let (left, right) = structure.moved_span(merge.left, merge.right)?;
            Area { left, right, ..merge }
        }
    };
    (!moved.is_single()).then_some(moved)
}

fn moved_split(split: i32, structure: &Structure) -> i32 {
    let (at, count) = (structure.at as i32, structure.count as i32);
    match split {
        split if at >= split => split,
        split if structure.insert => split + count,
        split => split - count.min(split - at),
    }
}

fn restructured(mut sheet: Sheet, structure: &Structure) -> Sheet {
    let name = sheet.name.clone();
    for cell in sheet.cells.values_mut().flat_map(|cells| cells.values_mut()) {
        if let Some(formula) = &cell.formula {
            cell.formula = Some(structure.rewrite(formula, &name).into());
        }
    }
    let grown = |size: u32, limit: u32| if structure.insert { (size + structure.count).min(limit) } else { size.saturating_sub(structure.count).max(1) };
    match structure.axis {
        Axis::Rows => {
            sheet.cells = moved_keys(sheet.cells, structure);
            sheet.rows = moved_keys(sheet.rows, structure);
            sheet.row_count = grown(sheet.row_count, MAX_ROWS);
        }
        Axis::Columns => {
            sheet.cells = sheet.cells.into_iter().map(|(row, cells)| (row, moved_keys(cells, structure))).filter(|(_, cells)| !cells.is_empty()).collect();
            sheet.columns = moved_keys(sheet.columns, structure);
            sheet.column_count = grown(sheet.column_count, MAX_COLUMNS);
        }
    }
    sheet.merges = sheet.merges.into_iter().filter_map(|merge| moved_merge(merge, structure)).collect();
    if let Some(freeze) = &mut sheet.freeze {
        match structure.axis {
            Axis::Rows => freeze.y_split = moved_split(freeze.y_split, structure),
            Axis::Columns => freeze.x_split = moved_split(freeze.x_split, structure),
        }
        freeze.start_row = if freeze.y_split > 0 { freeze.y_split } else { -1 };
        freeze.start_column = if freeze.x_split > 0 { freeze.x_split } else { -1 };
    }
    sheet
}

impl Document {
    pub(crate) fn renamed_names(&self, removed: Option<&SheetId>, rewrite: impl Fn(&str) -> String) -> Result<Option<Change>, SheetError> {
        self.renewed_resources(removed, rewrite, |filters| {
            if let Some(sheet) = removed {
                filters.remove(sheet.as_ref());
            }
        })
    }

    fn renewed_resources(&self, removed: Option<&SheetId>, rewrite: impl Fn(&str) -> String, refilter: impl Fn(&mut Map<String, Json>)) -> Result<Option<Change>, SheetError> {
        Ok(rewritten_resources(&self.book, removed, rewrite, refilter)?.map(|resources| Change::Resources(Some(resources))))
    }

    fn rewritten_elsewhere(&self, skipped: &SheetId, rewrite: impl Fn(&str, &str) -> String) -> Vec<Change> {
        let others = self.book.sheets.iter().filter(|(id, _)| *id != skipped);
        others
            .flat_map(|(id, sheet)| sheet.cells.iter().flat_map(move |(&row, cells)| cells.iter().map(move |(&column, cell)| (id, sheet, row, column, cell))))
            .filter_map(|(id, sheet, row, column, cell)| {
                let old = cell.formula.as_deref()?;
                let new = rewrite(old, &sheet.name);
                (new != old).then(|| Change::Cell(id.clone(), row, column, Some(Cell { formula: Some(new.into()), ..cell.clone() })))
            })
            .collect()
    }

    pub fn restructure(&mut self, id: &SheetId, axis: Axis, at: u32, count: u32, insert: bool) -> Result<(), SheetError> {
        let sheet = self.book.sheet(id)?;
        let name = sheet.name.clone();
        let structure = Structure { sheet: &name, axis, at, count, insert };
        let mut changes = self.rewritten_elsewhere(id, |formula, own| structure.rewrite(formula, own));
        let mut next = restructured(sheet.clone(), &structure);
        if insert && at > 0 {
            copy_line_format(&mut next, &structure);
        }
        changes.push(Change::Sheet(id.clone(), Some(Box::new(next))));
        changes.extend(self.renewed_resources(None, |formula| structure.rewrite(formula, ""), |filters| filter::restructured(filters, id, &structure))?);
        let last = at + count - 1;
        let area = match axis {
            Axis::Rows => Area::new(at, 0, last, self.book.sheet(id)?.column_count - 1),
            Axis::Columns => Area::new(0, at, self.book.sheet(id)?.row_count - 1, last),
        };
        self.apply(Focus { sheet: id.clone(), area }, changes)
    }

    pub fn check_name(&self, id: Option<&str>, name: &str) -> Result<(), NameProblem> {
        let name = name.trim();
        if name.is_empty() {
            return Err(NameProblem::Empty);
        }
        if name.chars().count() > LONGEST_NAME {
            return Err(NameProblem::TooLong);
        }
        if name.contains(FORBIDDEN_IN_NAMES) || name.starts_with('\'') || name.ends_with('\'') {
            return Err(NameProblem::Letters);
        }
        let taken = self.book.sheet_named(name).is_some_and(|sheet| Some(sheet.id.as_ref()) != id);
        if taken { Err(NameProblem::Taken) } else { Ok(()) }
    }

    fn free_name(&self, base: &str, first: usize) -> String {
        (first..).map(|number| format!("{base}{number}")).find(|name| self.book.sheet_named(name).is_none()).unwrap_or_else(|| base.to_owned())
    }

    pub fn add_sheet(&mut self, after: &SheetId) -> Result<SheetId, SheetError> {
        let sheet = Sheet::new(&self.free_name("Trang tính ", self.book.order.len() + 1));
        self.insert_sheet(sheet, after, None)
    }

    pub fn duplicate_sheet(&mut self, id: &SheetId) -> Result<SheetId, SheetError> {
        const LONGEST_BASE: usize = LONGEST_NAME - 5;
        let source = self.book.sheet(id)?;
        let base: String = source.name.chars().take(LONGEST_BASE).collect();
        let name = (2..).map(|number| format!("{base} ({number})")).find(|name| self.book.sheet_named(name).is_none()).unwrap_or(base);
        let mut copy = source.clone();
        copy.id = Sheet::new("").id;
        copy.name = name.into();
        copy.hidden = false;
        let new = copy.id.clone();
        let refilter = |filters: &mut Map<String, Json>| {
            if let Some(filter) = filters.get(id.as_ref()).cloned() {
                filters.insert(new.as_ref().to_owned(), filter);
            }
        };
        let resources = self.renewed_resources(None, str::to_owned, refilter)?;
        self.insert_sheet(copy, id, resources)
    }

    fn insert_sheet(&mut self, sheet: Sheet, after: &SheetId, resources: Option<Change>) -> Result<SheetId, SheetError> {
        let id = sheet.id.clone();
        let mut order = self.book.order.clone();
        let place = order.iter().position(|other| other == after).map_or(order.len(), |index| index + 1);
        order.insert(place, id.clone());
        let focus = Focus { sheet: id.clone(), area: Area::cell(0, 0) };
        let mut changes = vec![Change::Sheet(id.clone(), Some(Box::new(sheet))), Change::Order(order)];
        changes.extend(resources);
        self.apply(focus, changes)?;
        Ok(id)
    }

    pub fn rename_sheet(&mut self, id: &SheetId, name: &str) -> Result<(), SheetError> {
        let name = name.trim();
        let mut sheet = self.book.sheet(id)?.clone();
        let old = std::mem::replace(&mut sheet.name, name.into());
        for cell in sheet.cells.values_mut().flat_map(|cells| cells.values_mut()) {
            if let Some(formula) = &cell.formula {
                cell.formula = Some(renamed(formula, &old, name).into());
            }
        }
        let mut changes = self.rewritten_elsewhere(id, |formula, _| renamed(formula, &old, name));
        changes.push(Change::Sheet(id.clone(), Some(Box::new(sheet))));
        changes.extend(self.renamed_names(None, |formula| renamed(formula, &old, name))?);
        self.apply(Focus { sheet: id.clone(), area: Area::cell(0, 0) }, changes)
    }

    pub fn delete_sheet(&mut self, id: &SheetId) -> Result<Option<SheetId>, SheetError> {
        let visible: Vec<&SheetId> = self.book.order.iter().filter(|other| self.book.sheets.get(*other).is_some_and(|sheet| !sheet.hidden)).collect();
        let Some(index) = visible.iter().position(|other| *other == id).filter(|_| visible.len() > 1) else { return Ok(None) };
        let next = visible[if index == 0 { 1 } else { index - 1 }].clone();
        let order = self.book.order.iter().filter(|other| *other != id).cloned().collect();
        let focus = Focus { sheet: next.clone(), area: Area::cell(0, 0) };
        let name = self.book.sheet(id)?.name.clone();
        let mut changes = vec![Change::Order(order), Change::Sheet(id.clone(), None)];
        changes.extend(self.renamed_names(Some(id), |formula| without_sheet(formula, &name))?);
        self.apply(focus, changes)?;
        Ok(Some(next))
    }

    pub fn move_sheet(&mut self, id: &SheetId, to: usize) -> Result<(), SheetError> {
        let mut order: Vec<SheetId> = self.book.order.iter().filter(|other| *other != id).cloned().collect();
        order.insert(to.min(order.len()), id.clone());
        if order == self.book.order {
            return Ok(());
        }
        self.apply(Focus { sheet: id.clone(), area: Area::cell(0, 0) }, vec![Change::Order(order)])
    }

    pub fn set_tab_color(&mut self, id: &SheetId, color: Option<&str>) -> Result<(), SheetError> {
        self.apply(Focus { sheet: id.clone(), area: Area::cell(0, 0) }, vec![Change::TabColor(id.clone(), color.map(Arc::from))])
    }

    pub fn set_hidden(&mut self, id: &SheetId, hidden: bool) -> Result<bool, SheetError> {
        let shown = self.sheets().filter(|sheet| !sheet.hidden).count();
        if hidden && shown < 2 {
            return Ok(false);
        }
        self.apply(Focus { sheet: id.clone(), area: Area::cell(0, 0) }, vec![Change::Hidden(id.clone(), hidden)])?;
        Ok(true)
    }

    pub fn merge(&mut self, id: &SheetId, area: Area, center: bool) -> Result<(), SheetError> {
        if area.is_single() {
            return Ok(());
        }
        let mut merges = self.book.sheet(id)?.merges.clone();
        merges.retain(|merge| !merge.touches(&area));
        merges.push(area);
        let cells = self.existing(id, area)?;
        let kept = cells.iter().find(|(_, _, cell)| !cell.value.is_empty() || cell.is_formula()).map(|(row, column, cell)| (*row, *column, cell.clone()));
        let mut anchor = self.book.sheet(id)?.cell(area.top, area.left).cloned().unwrap_or_default();
        if let Some((row, column, cell)) = kept.filter(|(row, column, _)| (*row, *column) != (area.top, area.left)) {
            let shift = (i64::from(area.top) - i64::from(row), i64::from(area.left) - i64::from(column));
            let style = self.carried_style(id, (row, column), (area.top, area.left), &cell.style);
            anchor = Cell { formula: cell.formula.as_deref().map(|formula| crate::formula::shifted(formula, shift.0, shift.1).into()), style, ..cell };
        }
        if center {
            let mut style = self.book.style(&anchor.style).cloned().unwrap_or_default();
            style.insert("ht".to_owned(), json!(2));
            anchor.style = self.book.intern(style);
        }
        let mut changes = vec![Change::Merges(id.clone(), merges)];
        for (row, column, mut cell) in cells {
            cell.clear_content();
            changes.push(Change::Cell(id.clone(), row, column, Some(cell)));
        }
        changes.push(Change::Cell(id.clone(), area.top, area.left, Some(anchor)));
        self.apply(Focus { sheet: id.clone(), area }, changes)
    }

    pub fn unmerge(&mut self, id: &SheetId, area: Area) -> Result<(), SheetError> {
        let sheet = self.book.sheet(id)?;
        let merges: Vec<Area> = sheet.merges.iter().copied().filter(|merge| !merge.touches(&area)).collect();
        if merges.len() == sheet.merges.len() {
            return Ok(());
        }
        self.apply(Focus { sheet: id.clone(), area }, vec![Change::Merges(id.clone(), merges)])
    }

    pub fn change_lines(&mut self, id: &SheetId, axis: Axis, indexes: impl IntoIterator<Item = u32>, change: impl Fn(&mut Line)) -> Result<(), SheetError> {
        let sheet = self.book.sheet(id)?;
        let lines = if axis == Axis::Rows { &sheet.rows } else { &sheet.columns };
        let mut focus: Option<Area> = None;
        let mut changes = Vec::new();
        for index in indexes {
            let mut line = lines.get(&index).cloned().unwrap_or_default();
            change(&mut line);
            let area = if axis == Axis::Rows { Area::new(index, 0, index, sheet.column_count - 1) } else { Area::new(0, index, sheet.row_count - 1, index) };
            focus = Some(focus.map_or(area, |focus| focus.union(&area)));
            changes.push(Change::Line(id.clone(), axis, index, (line != Line::default()).then_some(line)));
        }
        let Some(area) = focus else { return Ok(()) };
        self.apply(Focus { sheet: id.clone(), area }, changes)
    }

    pub fn set_size(&mut self, id: &SheetId, axis: Axis, indexes: impl IntoIterator<Item = u32>, size: Option<f64>) -> Result<(), SheetError> {
        self.change_lines(id, axis, indexes, |line| match axis {
            Axis::Columns => line.w = size,
            Axis::Rows => {
                line.h = size;
                line.ah = None;
                line.ia = size.map(|_| json!(0));
            }
        })
    }

    pub fn set_lines_hidden(&mut self, id: &SheetId, axis: Axis, indexes: impl IntoIterator<Item = u32>, hidden: bool) -> Result<(), SheetError> {
        self.change_lines(id, axis, indexes, |line| line.hd = hidden.then(|| json!(1)))
    }

    pub fn freeze(&mut self, id: &SheetId, rows: u32, columns: u32) -> Result<(), SheetError> {
        let split = |count: u32| (count as i32, if count > 0 { count as i32 } else { -1 });
        let ((y_split, start_row), (x_split, start_column)) = (split(rows), split(columns));
        self.apply(Focus { sheet: id.clone(), area: Area::cell(rows, columns) }, vec![Change::Freeze(id.clone(), Some(Freeze { x_split, y_split, start_row, start_column }))])
    }

    pub fn show_gridlines(&mut self, id: &SheetId, shown: bool) -> Result<(), SheetError> {
        self.apply(Focus { sheet: id.clone(), area: Area::cell(0, 0) }, vec![Change::Gridlines(id.clone(), shown)])
    }
}

fn copy_line_format(sheet: &mut Sheet, structure: &Structure) {
    let source = structure.at - 1;
    let inserted = structure.at..structure.at + structure.count;
    let styled = |cell: &Cell| Cell { style: cell.style.clone(), ..Cell::default() };
    match structure.axis {
        Axis::Rows => {
            let cells: BTreeMap<u32, Cell> = sheet.cells.get(&source).into_iter().flatten().map(|(&column, cell)| (column, styled(cell))).filter(|(_, cell)| !cell.is_blank()).collect();
            let line = sheet.rows.get(&source).filter(|line| !line.hidden()).cloned();
            for row in inserted {
                if !cells.is_empty() {
                    sheet.cells.insert(row, cells.clone());
                }
                line.iter().for_each(|line| drop(sheet.rows.insert(row, line.clone())));
            }
        }
        Axis::Columns => {
            let line = sheet.columns.get(&source).filter(|line| !line.hidden()).cloned();
            for column in inserted.clone() {
                line.iter().for_each(|line| drop(sheet.columns.insert(column, line.clone())));
            }
            for cells in sheet.cells.values_mut() {
                let Some(cell) = cells.get(&source).map(styled).filter(|cell| !cell.is_blank()) else { continue };
                cells.extend(inserted.clone().map(|column| (column, cell.clone())));
            }
        }
    }
}
