use crate::app::App;
use chrono::Local;
use office_paint::Fonts;
use office_sheet::{Area, Axis, Document, Picked, SheetError, SheetId, Value};
use std::ops::RangeInclusive;

const NOTHING_TO_SUM: &str = "Không có dãy số liền kề để tính. Hãy chọn vùng số liệu rồi bấm lại.";
const NOTHING_TO_SORT: &str = "Không tìm thấy bảng dữ liệu để sắp xếp. Hãy chọn vùng cần sắp xếp (từ 2 dòng trở lên).";
const MERGED: &str = "Vùng này có ô gộp nên chưa sắp xếp được. Hãy bỏ gộp ô trước.";
const FIT_ROWS: usize = 5000;
const FIT_LINES: usize = 500;
const LEAST_WIDTH: f32 = 30.0;
const WIDEST: f32 = 600.0;
const CELL_GAP: f32 = 8.0;

pub(super) fn within_used(document: &Document, sheet: &SheetId, area: Area) -> Result<Area, SheetError> {
    let sheet = document.sheet(sheet)?;
    let used = sheet.used().unwrap_or(Area::cell(area.top, area.left));
    let whole_columns = area.rows() == sheet.row_count;
    let whole_rows = area.columns() == sheet.column_count;
    Ok(Area {
        bottom: if whole_columns { area.bottom.min(used.bottom.max(area.top)) } else { area.bottom },
        right: if whole_rows { area.right.min(used.right.max(area.left)) } else { area.right },
        ..area
    })
}

fn is_number(document: &Document, sheet: &SheetId, row: u32, column: u32) -> bool {
    matches!(document.value_at(sheet, row, column), Value::Number(_))
}

fn beside(document: &Document, sheet: &SheetId, (row, column): (u32, u32)) -> Option<Area> {
    let up = (0..row).rev().take_while(|&row| is_number(document, sheet, row, column)).last();
    if let Some(top) = up {
        return Some(Area::new(top, column, row - 1, column));
    }
    let left = (0..column).rev().take_while(|&column| is_number(document, sheet, row, column)).last()?;
    Some(Area::new(row, left, row, column - 1))
}

fn totals(document: &Document, sheet: &SheetId, area: Area, active: (u32, u32)) -> Vec<(u32, u32, Area)> {
    let has_number = |area: Area| area.cells().any(|(row, column)| is_number(document, sheet, row, column));
    if area.is_single() {
        return beside(document, sheet, active).map(|source| (active.0, active.1, source)).into_iter().collect();
    }
    let is_free = |row: u32, column: u32| document.editable_at(sheet, row, column).is_empty();
    if area.rows() == 1 {
        let target = if is_free(area.top, area.right) { area.right } else { (area.right + 1..).find(|&column| is_free(area.top, column)).unwrap_or(area.right + 1) };
        return if has_number(area) { vec![(area.top, target, Area { right: area.right.min(target - 1), ..area })] } else { Vec::new() };
    }
    let lane = |column: u32| Area { left: column, right: column, ..area };
    let target = |column: u32| if is_free(area.bottom, column) { area.bottom } else { (area.bottom + 1..).find(|&row| is_free(row, column)).unwrap_or(area.bottom + 1) };
    (area.left..=area.right).filter(|&column| has_number(lane(column))).map(|column| (target(column), column, Area { bottom: area.bottom.min(target(column) - 1), ..lane(column) })).collect()
}

fn region(document: &Document, sheet: &SheetId, start: Area) -> Result<Area, SheetError> {
    let data = document.sheet(sheet)?;
    let (rows, columns) = (data.row_count - 1, data.column_count - 1);
    let filled = |area: Area| area.cells().any(|(row, column)| data.cell(row, column).is_some_and(|cell| !cell.shown_value().is_empty()));
    let mut area = start;
    loop {
        let (top, left, bottom, right) = (area.top.saturating_sub(1), area.left.saturating_sub(1), (area.bottom + 1).min(rows), (area.right + 1).min(columns));
        let mut next = area;
        if top < area.top && filled(Area::new(top, left, top, right)) {
            next.top = top;
        }
        if bottom > area.bottom && filled(Area::new(bottom, left, bottom, right)) {
            next.bottom = bottom;
        }
        if left < area.left && filled(Area::new(top, left, bottom, left)) {
            next.left = left;
        }
        if right > area.right && filled(Area::new(top, right, bottom, right)) {
            next.right = right;
        }
        if next == area {
            return Ok(area);
        }
        area = next;
    }
}

pub(super) fn data_area(document: &Document, sheet: &SheetId, area: Area) -> Result<Area, SheetError> {
    if area.is_single() { region(document, sheet, area) } else { within_used(document, sheet, area) }
}

fn sortable(document: &Document, sheet: &SheetId, picked: Picked) -> Result<Area, SheetError> {
    let whole = picked.area.rows() == document.sheet(sheet)?.row_count;
    let table = region(document, sheet, Area::cell(picked.active.0, picked.active.1))?;
    if picked.area.rows() == 1 || (whole && picked.area.columns() == 1) {
        return Ok(Area { top: (table.top + 1).min(table.bottom), ..table });
    }
    let area = within_used(document, sheet, picked.area)?;
    if whole {
        return Ok(Area { top: (table.top + 1).min(area.bottom), ..area });
    }
    Ok(if area.columns() == 1 { Area { left: table.left, right: table.right, ..area } } else { area })
}

impl App {
    pub(super) fn total(&self, function: &str) {
        let Some(found) = self.edit(|document, sheet, picked| {
            let area = within_used(document, sheet, picked.area)?;
            let found = totals(document, sheet, area, picked.active);
            let texts = found.iter().map(|(row, column, source)| (*row, *column, format!("={function}({})", source.label()))).collect::<Vec<_>>();
            let place = found.iter().map(|&(row, column, _)| Area::cell(row, column)).reduce(|place, cell| place.union(&cell));
            if let Some(place) = place {
                document.type_all(sheet, place, texts)?;
            }
            Ok(found)
        }) else {
            return;
        };
        let Some((row, column, source)) = found.first().copied() else { return self.fail(NOTHING_TO_SUM) };
        self.with_book(|book| {
            book.view.pick(&book.document, row, column);
            book.view.reveal(row, column);
        });
        self.show_place();
        self.tell(&self.text.fill("Đã chèn ={0}({1})", &[function, &source.label()]));
    }

    pub(super) fn fill_toward(&self, axis: Axis, series: bool) {
        self.edit(|document, sheet, picked| {
            let area = within_used(document, sheet, picked.area)?;
            let (source, target) = match (axis, series) {
                (Axis::Rows, false) if area.rows() == 1 && area.top > 0 => (Area { top: area.top - 1, bottom: area.top - 1, ..area }, Area { top: area.top - 1, ..area }),
                (Axis::Columns, false) if area.columns() == 1 && area.left > 0 => (Area { left: area.left - 1, right: area.left - 1, ..area }, Area { left: area.left - 1, ..area }),
                (Axis::Rows, false) => (Area { bottom: area.top, ..area }, area),
                (Axis::Columns, false) => (Area { right: area.left, ..area }, area),
                (_, true) => return number_cells(document, sheet, area),
            };
            document.fill(sheet, source, target, false)
        });
    }

    pub(super) fn fill_beside(&self) {
        self.edit(|document, sheet, picked| {
            let area = picked.area;
            let used = document.sheet(sheet)?.used().map_or(area.bottom, |used| used.bottom);
            let run = |column: u32| (area.bottom + 1..=used).take_while(|&row| !document.value_at(sheet, row, column).is_empty()).last();
            let bottom = area.left.checked_sub(1).and_then(run).or_else(|| run(area.right + 1));
            bottom.map_or(Ok(()), |bottom| document.fill(sheet, area, Area { bottom, ..area }, true))
        });
    }

    pub(super) fn sort(&self, descending: bool) {
        let area = self.with_book(|book| {
            let (document, sheet, picked) = (&book.document, &book.view.sheet, book.view.picked);
            let area = sortable(document, sheet, picked)?;
            let merged = document.sheet(sheet)?.merges.iter().any(|merge| merge.touches(&area));
            Ok::<_, SheetError>((area, merged))
        });
        match area {
            Some(Ok((area, false))) if area.rows() > 1 => {
                self.edit(|document, sheet, picked| document.sort(sheet, area, picked.active.1, descending));
            }
            Some(Ok((area, true))) if area.rows() > 1 => self.fail(MERGED),
            Some(Err(error)) => {
                eprintln!("sheet: {error}");
                self.fail(NOTHING_TO_SORT);
            }
            _ => self.fail(NOTHING_TO_SORT),
        }
    }

    pub(super) fn pick_region(&self) {
        self.with_book(|book| {
            if let Ok(area) = region(&book.document, &book.view.sheet, Area::cell(book.view.picked.active.0, book.view.picked.active.1)) {
                book.view.pick_area(&book.document, area);
            }
        });
        self.show_place();
    }

    pub(super) fn fit(&self, axis: Axis, lines: RangeInclusive<u32>) {
        let mut fonts = self.desk.fonts.borrow_mut();
        let fonts = fonts.get_or_insert_with(Fonts::new);
        let outcome = self.with_book(|book| {
            let sheet = book.view.sheet.clone();
            let mut sizes = Vec::new();
            for line in lines.take(FIT_LINES) {
                sizes.push((line, if axis == Axis::Columns { book.widest(fonts, line)? } else { book.view.needed_height(&book.document, fonts, line)? }));
            }
            book.document.as_one(|document| sizes.into_iter().try_for_each(|(line, size)| document.set_size(&sheet, axis, line..=line, size)))?;
            book.view.refresh(&book.document)
        });
        if let Some(outcome) = outcome {
            self.settle(outcome);
        }
    }

    pub(super) fn type_now(&self, time: bool) {
        let now = Local::now();
        let text = if time { now.format("%H:%M") } else { now.format("%d/%m/%Y") }.to_string();
        self.edit(|document, sheet, picked| document.type_text(sheet, picked.active.0, picked.active.1, &text));
    }

    pub(super) fn copy_above(&self) {
        self.edit(|document, sheet, picked| {
            let (row, column) = picked.active;
            let Some(above) = row.checked_sub(1) else { return Ok(()) };
            document.fill(sheet, Area::cell(above, column), Area::new(above, column, row, column), false)
        });
    }

    pub(super) fn insert_lines(&self, axis: Axis, after: bool) {
        self.edit(|document, sheet, picked| {
            let (first, last) = span(picked.area, axis);
            document.restructure(sheet, axis, if after { last + 1 } else { first }, last - first + 1, true)
        });
    }

    pub(super) fn delete_lines(&self, axis: Axis) {
        self.edit(|document, sheet, picked| {
            let (first, last) = span(picked.area, axis);
            document.restructure(sheet, axis, first, last - first + 1, false)
        });
    }

    fn picked_axis(&self) -> Option<Axis> {
        self.with_book(|book| {
            let (area, sheet) = (book.view.picked.area, book.document.sheet(&book.view.sheet).ok()?);
            if area.rows() == sheet.row_count {
                return Some(Axis::Columns);
            }
            (area.columns() == sheet.column_count).then_some(Axis::Rows)
        })?
    }

    pub(super) fn insert_like_picked(&self) {
        self.insert_lines(self.picked_axis().unwrap_or(Axis::Rows), false);
    }

    pub(super) fn delete_like_picked(&self) {
        self.delete_lines(self.picked_axis().unwrap_or(Axis::Rows));
    }

    pub(super) fn hide_lines(&self, axis: Axis, hidden: bool) {
        self.edit(|document, sheet, picked| {
            let (first, last) = span(picked.area, axis);
            let lines = if hidden { first..=last } else { first.saturating_sub(1)..=last + 1 };
            document.set_lines_hidden(sheet, axis, lines, hidden)
        });
    }
}

impl super::Book {
    fn widest(&mut self, fonts: &mut Fonts, column: u32) -> Result<Option<f64>, SheetError> {
        let sheet = self.document.sheet(&self.view.sheet)?;
        let rows: Vec<u32> = sheet.cells.iter().filter(|(&row, cells)| cells.contains_key(&column) && sheet.merge_at(row, column).is_none()).map(|(&row, _)| row).take(FIT_ROWS).collect();
        let widest = rows.into_iter().map(|row| self.view.text_width(&self.document, fonts, row, column)).fold(0.0, f32::max);
        Ok((widest > 0.0).then(|| f64::from((widest + CELL_GAP).clamp(LEAST_WIDTH, WIDEST).ceil())))
    }
}

pub(super) fn span(area: Area, axis: Axis) -> (u32, u32) {
    match axis {
        Axis::Rows => (area.top, area.bottom),
        Axis::Columns => (area.left, area.right),
    }
}

fn number_cells(document: &mut Document, sheet: &SheetId, area: Area) -> Result<(), SheetError> {
    let down = area.rows() >= area.columns();
    let values = area.cells().map(|(row, column)| {
        let index = if down { row - area.top } else { column - area.left };
        let start = document.value_at(sheet, if down { area.top } else { row }, if down { column } else { area.left });
        let start = if let Value::Number(number) = start { number } else { 1.0 };
        (row, column, Value::Number(start + f64::from(index)))
    });
    let values = values.collect();
    let like = document.sheet(sheet)?.cell(area.top, area.left).map(|cell| cell.style.clone()).unwrap_or_default();
    document.put_values(sheet, area, values, &like)
}
