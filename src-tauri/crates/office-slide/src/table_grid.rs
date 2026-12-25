use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::table::{read_merges, Merge};
use serde_json::value::RawValue;
use std::ops::RangeInclusive;

pub(crate) const MOST_LINES: usize = 75;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CellRange {
    pub top: usize,
    pub left: usize,
    pub bottom: usize,
    pub right: usize,
}

#[derive(Clone, Default)]
pub(crate) struct TableGrid {
    pub data: Vec<Vec<String>>,
    pub styles: Option<Vec<Vec<Fields>>>,
    pub merges: Vec<Merge>,
    pub widths: Option<Vec<f64>>,
    pub heights: Option<Vec<f64>>,
}

impl CellRange {
    pub fn cell(row: usize, column: usize) -> Self {
        Self { top: row, left: column, bottom: row, right: column }
    }

    fn joined(self, other: Self) -> Self {
        Self { top: self.top.min(other.top), left: self.left.min(other.left), bottom: self.bottom.max(other.bottom), right: self.right.max(other.right) }
    }

    pub(crate) fn touches(self, other: Self) -> bool {
        self.top <= other.bottom && self.left <= other.right && self.bottom >= other.top && self.right >= other.left
    }

    pub fn rows(self) -> usize {
        self.bottom - self.top + 1
    }

    pub fn columns(self) -> usize {
        self.right - self.left + 1
    }

    pub(crate) fn cells(self) -> impl Iterator<Item = (usize, usize)> {
        (self.top..=self.bottom).flat_map(move |row| (self.left..=self.right).map(move |column| (row, column)))
    }
}

fn flipped<T: Clone>(rows: &[Vec<T>]) -> Vec<Vec<T>> {
    (0..rows.first().map_or(0, Vec::len)).map(|column| rows.iter().map(|row| row[column].clone()).collect()).collect()
}

fn padded<T: Clone + Default>(mut row: Vec<T>, count: usize) -> Vec<T> {
    row.resize(count, T::default());
    row
}

fn fitted(sizes: Option<Vec<f64>>, count: usize) -> Option<Vec<f64>> {
    let sizes = sizes?;
    let last = *sizes.last()?;
    Some((0..count).map(|index| sizes.get(index).copied().unwrap_or(last)).collect())
}

fn write_sizes(fields: &mut Fields, key: &str, sizes: Option<&Vec<f64>>) -> Result<(), SlideError> {
    let Some(sizes) = sizes else { return Ok(()) };
    let shown: Vec<String> = sizes.iter().map(f64::to_string).collect();
    fields.put(key, RawValue::from_string(format!("[{}]", shown.join(",")))?.into());
    Ok(())
}

impl TableGrid {
    pub fn of(element: &Element) -> Result<Self, SlideError> {
        let data: Vec<Vec<Option<String>>> = element.fields.get("tableData").ok_or(SlideError::NotEditable)?;
        let columns = data.iter().map(Vec::len).max().filter(|columns| *columns > 0).ok_or(SlideError::NotEditable)?;
        let rows = data.len();
        let styles = element.fields.get::<Vec<Vec<Option<Fields>>>>("tableCellStyles").filter(|styles| !styles.is_empty());
        let styles = styles.map(|mut styles| {
            styles.resize(rows, Vec::new());
            styles.into_iter().map(|row| padded(row.into_iter().map(Option::unwrap_or_default).collect(), columns)).collect()
        });
        Ok(Self {
            data: data.into_iter().map(|row| padded(row.into_iter().map(Option::unwrap_or_default).collect(), columns)).collect(),
            styles,
            merges: read_merges(element, rows, columns),
            widths: fitted(element.fields.get("tableColumnWidths"), columns),
            heights: fitted(element.fields.get("tableRowHeights"), rows),
        })
    }

    pub fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        let merges: Vec<Fields> = self.merges.iter().filter(|merge| merge.rows * merge.columns > 1).map(|merge| merge.fields()).collect::<Result<_, _>>()?;
        fields.set("tableData", &self.data)?;
        fields.set("tableRows", &self.data.len())?;
        fields.set("tableCols", &self.columns())?;
        if !merges.is_empty() || fields.raw("tableMerges").is_some() {
            fields.set("tableMerges", &merges)?;
        }
        if let Some(styles) = &self.styles {
            fields.set("tableCellStyles", styles)?;
        }
        write_sizes(fields, "tableColumnWidths", self.widths.as_ref())?;
        write_sizes(fields, "tableRowHeights", self.heights.as_ref())
    }

    pub fn refilled(self, data: Vec<Vec<String>>, has_header: bool) -> Self {
        let (rows, columns) = (data.len(), data.first().map_or(0, Vec::len));
        let body = usize::from(has_header);
        let styles = self.styles.filter(|styles| !styles.is_empty()).map(|styles| {
            let like = |row: usize| if row < styles.len() { row } else if styles.len() > body + 1 { styles.len() - 1 - (row - styles.len() + 1) % 2 } else { body.min(styles.len() - 1) };
            let style = |row: &Vec<Fields>, column: usize| row.get(column).or(row.last()).cloned().unwrap_or_default();
            (0..rows).map(|row| (0..columns).map(|column| style(&styles[like(row)], column)).collect()).collect()
        });
        let merges = self.merges.into_iter().filter(|merge| merge.row + merge.rows <= rows && merge.column + merge.columns <= columns).collect();
        Self { data, styles, merges, widths: fitted(self.widths, columns), heights: fitted(self.heights, rows) }
    }

    pub fn rows(&self) -> usize {
        self.data.len()
    }

    pub fn columns(&self) -> usize {
        self.data.first().map_or(0, Vec::len)
    }

    pub fn turned(&self) -> Self {
        Self {
            data: flipped(&self.data),
            styles: self.styles.as_ref().map(|styles| flipped(styles)),
            merges: self.merges.iter().map(|merge| Merge { row: merge.column, column: merge.row, rows: merge.columns, columns: merge.rows }).collect(),
            widths: self.heights.clone(),
            heights: self.widths.clone(),
        }
    }

    pub fn whole(&self, picked: CellRange) -> CellRange {
        let (last_row, last_column) = (self.rows() - 1, self.columns() - 1);
        let mut range = CellRange { top: picked.top.min(last_row), left: picked.left.min(last_column), bottom: picked.bottom.min(last_row), right: picked.right.min(last_column) };
        loop {
            let grown = self.merges.iter().map(|merge| merge.range()).filter(|merge| merge.touches(range)).fold(range, CellRange::joined);
            if grown == range {
                return range;
            }
            range = grown;
        }
    }

    pub fn is_one_cell(&self, range: CellRange) -> bool {
        self.whole(CellRange::cell(range.top, range.left)) == range
    }

    pub fn merge(&mut self, range: CellRange) {
        let texts: Vec<String> = range.cells().map(|(row, column)| std::mem::take(&mut self.data[row][column])).filter(|text| !text.trim().is_empty()).collect();
        self.data[range.top][range.left] = texts.join("\n");
        self.merges.retain(|merge| !merge.range().touches(range));
        self.merges.push(Merge { row: range.top, column: range.left, rows: range.rows(), columns: range.columns() });
    }

    pub fn widen(&mut self, column: usize, extra: usize) {
        let spans = |merge: &Merge| merge.column <= column && merge.column + merge.columns > column;
        let covered: Vec<usize> = self.merges.iter().filter(|merge| spans(merge)).flat_map(|merge| merge.row..merge.row + merge.rows).collect();
        let columns = self.columns();
        self.data.iter_mut().for_each(|row| (0..extra).for_each(|_| row.insert(column + 1, String::new())));
        self.styles.iter_mut().flatten().for_each(|row| (0..extra).for_each(|_| row.insert(column + 1, row[column].clone())));
        for merge in &mut self.merges {
            if spans(merge) {
                merge.columns += extra;
            } else if merge.column > column {
                merge.column += extra;
            }
        }
        let fresh = (0..self.rows()).filter(|row| !covered.contains(row)).map(|row| Merge { row, column, rows: 1, columns: extra + 1 });
        self.merges.extend(fresh);
        let widths = self.widths.take().unwrap_or_else(|| vec![1.0; columns]);
        let share = |(index, width): (usize, f64)| if index == column { vec![width / (extra + 1) as f64; extra + 1] } else { vec![width] };
        self.widths = Some(widths.into_iter().enumerate().flat_map(share).collect());
    }

    pub fn insert_columns(&mut self, at: usize, count: usize, like: usize) {
        self.data.iter_mut().for_each(|row| (0..count).for_each(|_| row.insert(at, String::new())));
        for row in self.styles.iter_mut().flatten() {
            let style = row[like].clone();
            (0..count).for_each(|_| row.insert(at, style.clone()));
        }
        if let Some(widths) = &mut self.widths {
            let width = widths[like];
            (0..count).for_each(|_| widths.insert(at, width));
        }
        for merge in &mut self.merges {
            if merge.column >= at {
                merge.column += count;
            } else if merge.column + merge.columns > at {
                merge.columns += count;
            }
        }
    }

    pub fn remove_columns(&mut self, gone: RangeInclusive<usize>) {
        let (from, to) = (*gone.start(), *gone.end());
        let mut merges = Vec::new();
        for merge in std::mem::take(&mut self.merges) {
            let last = merge.column + merge.columns - 1;
            let lost = (last.min(to) + 1).saturating_sub(merge.column.max(from));
            if lost == merge.columns {
                continue;
            }
            if gone.contains(&merge.column) {
                self.data[merge.row][to + 1] = std::mem::take(&mut self.data[merge.row][merge.column]);
                if let Some(styles) = &mut self.styles {
                    styles[merge.row][to + 1] = styles[merge.row][merge.column].clone();
                }
            }
            let column = if merge.column > to { merge.column - (to - from + 1) } else { merge.column.min(from) };
            merges.push(Merge { column, columns: merge.columns - lost, ..merge });
        }
        self.merges = merges;
        self.data.iter_mut().for_each(|row| drop(row.drain(gone.clone())));
        self.styles.iter_mut().flatten().for_each(|row| drop(row.drain(gone.clone())));
        self.widths.iter_mut().for_each(|widths| drop(widths.drain(gone.clone())));
    }
}
