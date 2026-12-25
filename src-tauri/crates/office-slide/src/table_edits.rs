use crate::color::css;
use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::table::Merge;
use crate::table_grid::{CellRange, TableGrid, MOST_LINES};
use crate::typing::{TextAlign, VerticalAlign};
use office_paint::Color;

pub const MOST_SPLIT: usize = 20;
const CELL_TEXT: f64 = 14.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TableChange {
    RowAbove,
    RowBelow,
    ColumnLeft,
    ColumnRight,
    DeleteRows,
    DeleteColumns,
    Merge,
    Split { rows: usize, columns: usize },
}

#[derive(Clone, Debug, PartialEq)]
pub enum CellChange {
    Fill(Color),
    Ink(Color),
    Bold(bool),
    Size(f64),
    Font(String),
    Align(TextAlign),
    Vertical(VerticalAlign),
}

#[derive(Clone, Debug, PartialEq)]
pub struct CellLook {
    pub bold: bool,
    pub size: f64,
    pub font: String,
    pub align: TextAlign,
    pub vertical: VerticalAlign,
}

fn portions(start: usize, length: usize, count: usize) -> Vec<(usize, usize)> {
    (0..count).map(|index| (start + index * length / count, (index + 1) * length / count - index * length / count)).collect()
}

fn split(grid: &mut TableGrid, range: CellRange, (rows, columns): (usize, usize)) -> bool {
    let is_wrong = |count: usize| !(1..=MOST_SPLIT).contains(&count);
    let (more_rows, more_columns) = (rows.saturating_sub(range.rows()), columns.saturating_sub(range.columns()));
    if is_wrong(rows) || is_wrong(columns) || (rows, columns) == (1, 1) || grid.rows() + more_rows > MOST_LINES || grid.columns() + more_columns > MOST_LINES {
        return false;
    }
    if more_columns > 0 {
        grid.widen(range.right, more_columns);
    }
    if more_rows > 0 {
        let mut turned = grid.turned();
        turned.widen(range.bottom, more_rows);
        *grid = turned.turned();
    }
    let region = CellRange { bottom: range.bottom + more_rows, right: range.right + more_columns, ..range };
    grid.merges.retain(|merge| !merge.range().touches(region));
    for (row, rows) in portions(region.top, region.rows(), rows) {
        for (column, columns) in portions(region.left, region.columns(), columns) {
            grid.merges.push(Merge { row, column, rows, columns });
            if let Some(styles) = &mut grid.styles {
                styles[row][column] = styles[range.top][range.left].clone();
            }
        }
    }
    true
}

fn shaded(element: &Element, grid: &TableGrid) -> Result<Vec<Vec<Fields>>, SlideError> {
    let has_header = element.fields.flag("tableHeaderRow");
    let own = |key: &str, fallback: &str| element.fields.text(key).unwrap_or_else(|| fallback.to_owned());
    let mut styles = grid.styles.clone().unwrap_or_else(|| vec![vec![Fields::default(); grid.columns()]; grid.rows()]);
    for (row, line) in styles.iter_mut().enumerate() {
        let is_header = row == 0 && has_header;
        let fill = if is_header { own("tableHeaderColor", "#D83B01") } else if row % 2 == 0 { "#F8FAFC".to_owned() } else { "#FFFFFF".to_owned() };
        let ink = if is_header { own("tableHeaderTextColor", "#FFFFFF") } else { "#1E293B".to_owned() };
        for style in line {
            for (key, value) in [("fill", fill.as_str()), ("color", &ink), ("align", "center"), ("verticalAlign", "middle")] {
                if style.raw(key).is_none() {
                    style.set(key, value)?;
                }
            }
            if style.raw("bold").is_none() {
                style.set("bold", &is_header)?;
            }
        }
    }
    Ok(styles)
}

fn insert_rows(grid: &TableGrid, at: usize, has_header: bool) -> TableGrid {
    let above = at.saturating_sub(1);
    let like = if has_header && above == 0 && grid.rows() > 1 && at > 0 { 1 } else { above };
    let mut turned = grid.turned();
    turned.insert_columns(at, 1, like);
    turned.turned()
}

fn is_allowed(grid: &TableGrid, range: CellRange, change: TableChange) -> bool {
    match change {
        TableChange::RowAbove | TableChange::RowBelow => grid.rows() < MOST_LINES,
        TableChange::ColumnLeft | TableChange::ColumnRight => grid.columns() < MOST_LINES,
        TableChange::DeleteRows => range.rows() < grid.rows(),
        TableChange::DeleteColumns => range.columns() < grid.columns(),
        TableChange::Merge => !grid.is_one_cell(range),
        TableChange::Split { .. } => grid.is_one_cell(range),
    }
}

fn without_rows(grid: &TableGrid, range: CellRange) -> TableGrid {
    let mut turned = grid.turned();
    turned.remove_columns(range.top..=range.bottom);
    turned.turned()
}

fn changed(element: &Element, picked: CellRange, change: TableChange) -> Result<Option<TableGrid>, SlideError> {
    let mut grid = TableGrid::of(element)?;
    let range = grid.whole(picked);
    let has_header = element.fields.flag("tableHeaderRow");
    if !is_allowed(&grid, range, change) {
        return Ok(None);
    }
    match change {
        TableChange::RowAbove => grid = insert_rows(&grid, range.top, has_header),
        TableChange::RowBelow => grid = insert_rows(&grid, range.bottom + 1, has_header),
        TableChange::ColumnLeft => grid.insert_columns(range.left, 1, range.left.saturating_sub(1)),
        TableChange::ColumnRight => grid.insert_columns(range.right + 1, 1, range.right),
        TableChange::DeleteRows => grid = without_rows(&grid, range),
        TableChange::DeleteColumns => grid.remove_columns(range.left..=range.right),
        TableChange::Merge => grid.merge(range),
        TableChange::Split { rows, columns } => {
            if rows > range.rows() {
                grid.styles = Some(shaded(element, &grid)?);
            }
            if !split(&mut grid, range, (rows, columns)) {
                return Ok(None);
            }
        }
    }
    Ok(Some(grid))
}

impl CellChange {
    fn write(&self, style: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Fill(color) => style.set("fill", &css(*color)),
            Self::Ink(color) => style.set("color", &css(*color)),
            Self::Bold(on) => style.set("bold", on),
            Self::Size(size) => style.set_number("fontSize", *size),
            Self::Font(font) => style.set("fontFace", font),
            Self::Align(align) => style.set("align", align.name()),
            Self::Vertical(vertical) => style.set("verticalAlign", vertical.name()),
        }
    }
}

impl Document {
    pub fn add_table(&mut self, slide: usize, rows: usize, columns: usize) -> Result<ElementId, SlideError> {
        let (rows, columns) = (rows.clamp(1, MOST_LINES), columns.clamp(1, MOST_LINES));
        let data: Vec<Vec<String>> = (0..rows).map(|row| (0..columns).map(|column| if row == 0 { format!("Cột {}", column + 1) } else { format!("Ô {row},{}", column + 1) }).collect()).collect();
        let mut fields = placed("el-table", "table")?;
        put_frame(&mut fields, [10.0, 20.0, 80.0, 60.0])?;
        fields.set("tableRows", &rows)?;
        fields.set("tableCols", &columns)?;
        fields.set("tableData", &data)?;
        fields.set("tableHeaderRow", &true)?;
        fields.set("tableHeaderColor", "#D83B01")?;
        fields.set("tableHeaderTextColor", "#FFFFFF")?;
        self.add(slide, fields)
    }

    pub fn change_table(&mut self, slide: usize, id: &ElementId, picked: CellRange, change: TableChange) -> Result<bool, SlideError> {
        let Some(grid) = changed(self.element(slide, id)?, picked, change)? else { return Ok(false) };
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| grid.write(fields))?;
        Ok(true)
    }

    pub(crate) fn cell_look(&self, slide: usize, id: &ElementId, (row, column): (usize, usize)) -> Result<CellLook, SlideError> {
        let element = self.element(slide, id)?;
        let styles = shaded(element, &TableGrid::of(element)?)?;
        let style = styles.get(row).and_then(|row| row.get(column)).ok_or(SlideError::NotEditable)?;
        Ok(CellLook {
            bold: style.flag("bold"),
            size: style.number("fontSize").unwrap_or(CELL_TEXT),
            font: style.text("fontFace").unwrap_or_else(|| "Segoe UI".to_owned()),
            align: TextAlign::read(style.text("align").as_deref()).unwrap_or(TextAlign::Center),
            vertical: VerticalAlign::read(style.text("verticalAlign").as_deref()).unwrap_or(VerticalAlign::Middle),
        })
    }

    pub fn change_cells(&mut self, slide: usize, id: &ElementId, picked: CellRange, change: &CellChange) -> Result<(), SlideError> {
        let element = self.element(slide, id)?.clone();
        let mut grid = TableGrid::of(&element)?;
        let range = grid.whole(picked);
        let (rows, columns) = (grid.rows(), grid.columns());
        let styles = grid.styles.get_or_insert_with(|| vec![vec![Fields::default(); columns]; rows]);
        for (row, column) in range.cells() {
            change.write(&mut styles[row][column])?;
        }
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| fields.set("tableCellStyles", styles))
    }

    pub(crate) fn set_cell(&mut self, slide: usize, id: &ElementId, (row, column): (usize, usize), text: &str) -> Result<(), SlideError> {
        let mut grid = TableGrid::of(self.element(slide, id)?)?;
        let cell = grid.data.get_mut(row).and_then(|row| row.get_mut(column)).ok_or(SlideError::NotEditable)?;
        *cell = text.to_owned();
        self.edit(Grouping::Typing(id.clone()), slide, std::slice::from_ref(id), |_, fields| fields.set("tableData", &grid.data))
    }

    pub(crate) fn clear_cells(&mut self, slide: usize, id: &ElementId, range: CellRange) -> Result<(), SlideError> {
        let mut grid = TableGrid::of(self.element(slide, id)?)?;
        range.cells().for_each(|(row, column)| grid.data[row][column].clear());
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| fields.set("tableData", &grid.data))
    }

    pub fn set_table_header(&mut self, slide: usize, ids: &[ElementId], shown: bool) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if element.kind != Kind::Table {
                return Ok(());
            }
            fields.set("tableHeaderRow", &shown)?;
            clear_header(fields, &["fill", "color", "bold"])
        })
    }

    pub fn set_table_colors(&mut self, slide: usize, ids: &[ElementId], (header, ink): (&str, &str)) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if element.kind != Kind::Table {
                return Ok(());
            }
            for (key, value) in [("tableHeaderColor", header), ("tableHeaderTextColor", ink)] {
                fields.set(key, value)?;
            }
            clear_header(fields, &["fill", "color"])
        })
    }
}

fn clear_header(fields: &mut Fields, keys: &[&str]) -> Result<(), SlideError> {
    let Some(mut styles) = fields.get::<Vec<Vec<Option<Fields>>>>("tableCellStyles") else { return Ok(()) };
    let header = styles.first_mut().into_iter().flatten().flatten();
    header.for_each(|style| keys.iter().for_each(|key| style.remove(key)));
    fields.set("tableCellStyles", &styles)
}
