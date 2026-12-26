use crate::address::{Area, MAX_COLUMNS, MAX_ROWS};
use crate::book::SheetId;
use crate::cell::{Cell, StyleRef, Value};
use crate::document::{Change, Document, Focus};
use crate::error::SheetError;
use crate::format::is_moment;
use crate::formula::{shifted, Relocation};
use crate::layers::is_layered;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Clone, Debug)]
pub struct Clip {
    pub sheet: SheetId,
    pub area: Area,
    pub text: String,
    pub cut: bool,
    revision: u64,
    cells: Vec<(u32, u32, Cell)>,
    merges: Vec<Area>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paste {
    All,
    Values,
    Formats,
}

fn quoted(text: String) -> String {
    if text.contains(['\t', '\n', '\r', '"']) { format!("\"{}\"", text.replace('"', "\"\"")) } else { text }
}

pub fn parse_table(text: &str) -> Vec<Vec<String>> {
    let mut rows = vec![vec![String::new()]];
    let mut letters = text.strip_suffix("\r\n").or_else(|| text.strip_suffix('\n')).unwrap_or(text).chars().peekable();
    let mut inside = false;
    while let Some(letter) = letters.next() {
        let row = rows.last_mut().expect("a row is always open");
        let field = row.last_mut().expect("a field is always open");
        match letter {
            '"' if inside && letters.peek() == Some(&'"') => {
                letters.next();
                field.push('"');
            }
            '"' if inside => inside = false,
            '"' if field.is_empty() => inside = true,
            '\t' if !inside => row.push(String::new()),
            '\r' if !inside => {}
            '\n' if !inside => rows.push(vec![String::new()]),
            letter => field.push(letter),
        }
    }
    rows
}

impl Document {
    pub fn copy(&self, sheet: &SheetId, area: Area, cut: bool) -> Result<Clip, SheetError> {
        let used = self.sheet(sheet)?.used().map_or(area, |used| Area { bottom: area.bottom.min(used.bottom.max(area.top)), right: area.right.min(used.right.max(area.left)), ..area });
        let lines: Vec<String> = (used.top..=used.bottom)
            .map(|row| (used.left..=used.right).map(|column| quoted(self.shown_at(sheet, row, column).text)).collect::<Vec<_>>().join("\t"))
            .collect();
        let page = self.sheet(sheet)?;
        let mut places: BTreeSet<(u32, u32)> = self.existing(sheet, area)?.into_iter().map(|(row, column, _)| (row, column)).collect();
        places.extend(used.cells().filter(|(row, column)| is_layered(page, *row, *column)));
        let cells = places.into_iter().filter_map(|(row, column)| Some((row - area.top, column - area.left, self.lifted_cell(page, row, column)?))).collect();
        let merges = self.sheet(sheet)?.merges.iter().copied().filter(|merge| area.contains(merge.top, merge.left) && area.contains(merge.bottom, merge.right)).collect();
        Ok(Clip { sheet: sheet.clone(), area, text: lines.join("\n"), cut, revision: self.revision(), cells, merges })
    }

    pub fn paste(&mut self, clip: &Clip, sheet: &SheetId, target: Area, mode: Paste) -> Result<Area, SheetError> {
        let cut = clip.cut && clip.revision == self.revision();
        let (rows, columns) = (clip.area.rows(), clip.area.columns());
        let tiles = |wanted: u32, size: u32| if wanted > size && wanted.is_multiple_of(size) && !cut { wanted / size } else { 1 };
        let (down, across) = (tiles(target.rows(), rows), tiles(target.columns(), columns));
        let filled = Area::new(target.top, target.left, (target.top + rows * down - 1).min(MAX_ROWS - 1), (target.left + columns * across - 1).min(MAX_COLUMNS - 1));
        let mut next: HashMap<(u32, u32), Cell> = HashMap::new();
        if mode == Paste::All && cut {
            next.extend(clip.cells.iter().filter(|_| clip.sheet == *sheet).map(|(row, column, _)| ((clip.area.top + row, clip.area.left + column), Cell::default())));
        }
        for (row, column, cell) in self.existing(sheet, filled)? {
            next.insert((row, column), emptied(cell, mode));
        }
        for (tile_row, tile_column) in Area::new(0, 0, down - 1, across - 1).cells() {
            for (row, column, source) in &clip.cells {
                let (row, column) = (target.top + tile_row * rows + row, target.left + tile_column * columns + column);
                if !filled.contains(row, column) {
                    continue;
                }
                let old = next.remove(&(row, column)).unwrap_or_default();
                let shift = (i64::from(row) - i64::from(clip.area.top) - i64::from((row - target.top) % rows), i64::from(column) - i64::from(clip.area.left) - i64::from((column - target.left) % columns));
                let mut cell = pasted(source, old, mode, if cut { (0, 0) } else { shift });
                if mode != Paste::Values {
                    let before = (mode == Paste::Formats && cell.rich_text().is_some()).then(|| self.sheet(sheet).ok()?.cell(row, column).map(|old| self.whole_style(sheet, row, column, &old.style))).flatten();
                    cell.style = self.landed_style(sheet, row, column, &source.style);
                    if let Some(before) = before {
                        let after = self.whole_style(sheet, row, column, &cell.style);
                        cell.follow_font(&before, &after);
                    }
                }
                next.insert((row, column), cell);
            }
        }
        let mut changes: Vec<Change> = next.into_iter().map(|((row, column), cell)| Change::Cell(sheet.clone(), row, column, Some(cell))).collect();
        if mode == Paste::All {
            changes.extend(self.pasted_merges(clip, sheet, target, filled, cut)?);
            if cut && clip.sheet != *sheet {
                changes.extend(self.lost_merges(clip)?);
                changes.extend(clip.cells.iter().map(|(row, column, _)| Change::Cell(clip.sheet.clone(), clip.area.top + row, clip.area.left + column, None)));
            }
            if cut {
                changes = self.with_moved_references(clip, sheet, target, changes)?;
            }
        }
        self.apply(Focus { sheet: sheet.clone(), area: filled }, changes)?;
        Ok(filled)
    }

    fn pasted_merges(&self, clip: &Clip, sheet: &SheetId, target: Area, filled: Area, cut: bool) -> Result<Option<Change>, SheetError> {
        let old = &self.sheet(sheet)?.merges;
        let mut merges: Vec<Area> = old.iter().copied().filter(|merge| !merge.touches(&filled) && !(cut && clip.sheet == *sheet && merge.touches(&clip.area))).collect();
        merges.extend(clip.merges.iter().map(|merge| {
            let (top, left) = (target.top + merge.top - clip.area.top, target.left + merge.left - clip.area.left);
            Area::new(top, left, top + merge.rows() - 1, left + merge.columns() - 1)
        }));
        Ok((merges != *old).then(|| Change::Merges(sheet.clone(), merges)))
    }

    fn lost_merges(&self, clip: &Clip) -> Result<Option<Change>, SheetError> {
        let old = &self.sheet(&clip.sheet)?.merges;
        let kept: Vec<Area> = old.iter().copied().filter(|merge| !clip.merges.contains(merge)).collect();
        Ok((kept.len() != old.len()).then(|| Change::Merges(clip.sheet.clone(), kept)))
    }

    fn with_moved_references(&self, clip: &Clip, sheet: &SheetId, target: Area, mut changes: Vec<Change>) -> Result<Vec<Change>, SheetError> {
        let (from, to) = (self.sheet(&clip.sheet)?.name.clone(), self.sheet(sheet)?.name.clone());
        let shift = (i64::from(target.top) - i64::from(clip.area.top), i64::from(target.left) - i64::from(clip.area.left));
        let moved = Relocation { from: &from, area: clip.area, to: &to, rows: shift.0, columns: shift.1 };
        let mut written = HashSet::new();
        for change in &mut changes {
            let Change::Cell(id, row, column, cell) = change else { continue };
            written.insert((id.clone(), *row, *column));
            if let Some(formula) = cell.as_mut().and_then(|cell| cell.formula.as_mut()) {
                *formula = moved.rewrite(formula, &from, &to).into();
            }
        }
        for sheet in self.sheets() {
            for (&row, cells) in &sheet.cells {
                for (&column, cell) in cells {
                    let Some(formula) = cell.formula.as_deref() else { continue };
                    let next = moved.rewrite(formula, &sheet.name, &sheet.name);
                    if next != formula && !written.contains(&(sheet.id.clone(), row, column)) {
                        changes.push(Change::Cell(sheet.id.clone(), row, column, Some(Cell { formula: Some(next.into()), ..cell.clone() })));
                    }
                }
            }
        }
        changes.extend(self.renamed_names(None, |formula| moved.rewrite(formula, "", ""))?);
        Ok(changes)
    }

    pub fn paste_text(&mut self, sheet: &SheetId, row: u32, column: u32, text: &str) -> Result<Area, SheetError> {
        let table = parse_table(text);
        let width = table.iter().map(Vec::len).max().unwrap_or(1) as u32;
        let area = Area::new(row, column, (row + table.len() as u32 - 1).min(MAX_ROWS - 1), (column + width - 1).min(MAX_COLUMNS - 1));
        let line = |(index, line): (usize, Vec<String>)| line.into_iter().enumerate().map(move |(offset, text)| (row + index as u32, column + offset as u32, text));
        let texts = table.into_iter().enumerate().flat_map(line).filter(|(row, column, _)| area.contains(*row, *column)).collect();
        self.type_all(sheet, area, texts)?;
        Ok(area)
    }

    pub fn fill(&mut self, sheet: &SheetId, source: Area, target: Area, series: bool) -> Result<(), SheetError> {
        let down = target.left == source.left && target.right == source.right;
        let mut changes = Vec::new();
        let lanes = if down { source.left..=source.right } else { source.top..=source.bottom };
        for lane in lanes {
            let (first, last) = if down { (source.top, source.bottom) } else { (source.left, source.right) };
            let place = |index: u32| if down { (index, lane) } else { (lane, index) };
            let cells: Vec<Cell> = (first..=last).map(place).map(|(row, column)| Ok(self.sheet(sheet)?.cell(row, column).cloned().unwrap_or_default())).collect::<Result<_, SheetError>>()?;
            let step = series.then(|| self.series_step(sheet, place(first), &cells)).flatten();
            let (start, end) = if down { (target.top, target.bottom) } else { (target.left, target.right) };
            for index in (start..=end).filter(|index| !(first..=last).contains(index)) {
                let distance = i64::from(index) - i64::from(first);
                let length = cells.len() as i64;
                let source = &cells[distance.rem_euclid(length) as usize];
                let turns = distance.div_euclid(length);
                let mut cell = continued(source, step, turns * length, down);
                let (row, column) = place(index);
                cell.style = self.carried_style(sheet, place(first + distance.rem_euclid(length) as u32), (row, column), &source.style);
                changes.push(Change::Cell(sheet.clone(), row, column, Some(cell)));
            }
        }
        self.apply(Focus { sheet: sheet.clone(), area: target }, changes)
    }

    fn series_step(&self, sheet: &str, (row, column): (u32, u32), cells: &[Cell]) -> Option<f64> {
        if cells.iter().any(Cell::is_formula) {
            return None;
        }
        let numbers: Vec<f64> = cells.iter().map(|cell| cell.shown_value().as_number()).collect::<Option<_>>()?;
        if let [_] = numbers.as_slice() {
            return self.pattern_at(sheet, row, column).is_some_and(is_moment).then_some(1.0);
        }
        let step = numbers[1] - numbers[0];
        numbers.windows(2).all(|pair| (pair[1] - pair[0] - step).abs() < 1e-9).then_some(step)
    }

    pub fn sort(&mut self, sheet: &SheetId, area: Area, column: u32, descending: bool) -> Result<(), SheetError> {
        let mut rows: Vec<(u32, Value)> = (area.top..=area.bottom).map(|row| (row, self.value_at(sheet, row, column))).collect();
        rows.sort_by(|(_, first), (_, second)| compare(first, second, descending));
        let mut changes = Vec::new();
        for (row, (source, _)) in (area.top..).zip(rows).filter(|(row, (source, _))| row != source) {
            for column in area.left..=area.right {
                let cell = self.sheet(sheet)?.cell(source, column).cloned();
                let moved = cell.map(|cell| pasted(&cell, Cell::default(), Paste::All, (i64::from(row) - i64::from(source), 0)));
                changes.push(Change::Cell(sheet.clone(), row, column, moved));
            }
        }
        self.apply(Focus { sheet: sheet.clone(), area }, changes)
    }
}

fn emptied(cell: Cell, mode: Paste) -> Cell {
    match mode {
        Paste::All => Cell::default(),
        Paste::Formats => Cell { style: StyleRef::None, ..cell },
        Paste::Values => {
            let mut cell = cell;
            cell.clear_content();
            cell
        }
    }
}

fn pasted(source: &Cell, old: Cell, mode: Paste, (rows, columns): (i64, i64)) -> Cell {
    match mode {
        Paste::All => Cell { formula: source.formula.as_deref().map(|formula| shifted(formula, rows, columns).into()), ..source.clone() },
        Paste::Formats => Cell { style: source.style.clone(), ..old },
        Paste::Values => {
            let mut cell = Cell { style: old.style, ..source.clone() };
            cell.formula = None;
            cell
        }
    }
}

fn continued(source: &Cell, step: Option<f64>, offset: i64, down: bool) -> Cell {
    let mut cell = source.clone();
    if let Some(formula) = &source.formula {
        let (rows, columns) = if down { (offset, 0) } else { (0, offset) };
        cell.formula = Some(shifted(formula, rows, columns).into());
    } else if let (Some(step), Some(number)) = (step, source.shown_value().as_number()) {
        let next = number + step * offset as f64;
        cell.set_value(Value::Number(format!("{next:.12}").parse().unwrap_or(next)));
    }
    cell
}

fn compare(first: &Value, second: &Value, descending: bool) -> Ordering {
    let rank = |value: &Value| match value {
        Value::Number(_) => 0,
        Value::Text(_) => 1,
        Value::Boolean(_) => 2,
        Value::Empty => 3,
    };
    if first.is_empty() || second.is_empty() {
        return rank(first).cmp(&rank(second));
    }
    let order = match (first, second) {
        (Value::Number(first), Value::Number(second)) => first.total_cmp(second),
        (Value::Text(first), Value::Text(second)) => sort_key(first).cmp(&sort_key(second)),
        (Value::Boolean(first), Value::Boolean(second)) => first.cmp(second),
        _ => rank(first).cmp(&rank(second)),
    };
    if descending { order.reverse() } else { order }
}

fn sort_key(text: &str) -> (Vec<(usize, char)>, String) {
    let text = text.to_lowercase();
    (text.chars().map(|letter| letter_place(base_letter(letter))).collect(), text)
}

fn letter_place(letter: char) -> (usize, char) {
    const ALPHABET: &str = "aăâbcdđeêfghijklmnoôơpqrstuưvwxyz";
    ALPHABET.chars().position(|other| other == letter).map_or((usize::from(!letter.is_ascii()) * ALPHABET.len(), letter), |place| (place + 1, letter))
}

fn base_letter(letter: char) -> char {
    const FAMILIES: [(&str, char); 12] = [
        ("áàảãạ", 'a'),
        ("ăắằẳẵặ", 'ă'),
        ("âấầẩẫậ", 'â'),
        ("éèẻẽẹ", 'e'),
        ("êếềểễệ", 'ê'),
        ("íìỉĩị", 'i'),
        ("óòỏõọ", 'o'),
        ("ôốồổỗộ", 'ô'),
        ("ơớờởỡợ", 'ơ'),
        ("úùủũụ", 'u'),
        ("ưứừửữự", 'ư'),
        ("ýỳỷỹỵ", 'y'),
    ];
    FAMILIES.iter().find(|(family, _)| family.contains(letter)).map_or(letter, |(_, base)| *base)
}
