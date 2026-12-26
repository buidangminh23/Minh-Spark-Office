use super::entry::Mode;
use crate::app::App;
use crate::{Act, GridCursor, PointerStep, Popup};
use office_sheet::{Area, Axis, Hit, Paste, HEADER_HEIGHT, HEADER_WIDTH};
use slint::TimerMode;
use std::time::Duration;

const GLIDE_TICK: Duration = Duration::from_millis(40);
const GLIDE_SHARE: f64 = 0.6;
const LEAST_SIZE: f64 = 4.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) enum Drag {
    #[default]
    None,
    Cells,
    Rows(u32),
    Columns(u32),
    Resize { axis: Axis, index: u32, from: f32, size: f64 },
    Fill,
    Point { row: u32, column: u32 },
}

fn fill_target(source: Area, row: u32, column: u32) -> Area {
    if source.contains(row, column) {
        return source;
    }
    let down = i64::from(row.saturating_sub(source.bottom).max(source.top.saturating_sub(row)));
    let across = i64::from(column.saturating_sub(source.right).max(source.left.saturating_sub(column)));
    if down >= across {
        Area { top: source.top.min(row), bottom: source.bottom.max(row), ..source }
    } else {
        Area { left: source.left.min(column), right: source.right.max(column), ..source }
    }
}

impl App {
    pub(super) fn pointer(&self, step: PointerStep, (x, y): (f32, f32), extend: bool, plain_copy: bool, caret: usize) {
        self.grid.pointer.set((x, y));
        match step {
            PointerStep::Press => self.press(extend, plain_copy, caret),
            PointerStep::Context => self.open_context(),
            PointerStep::Drag => self.drag_along(),
            PointerStep::Release => self.release(plain_copy),
            PointerStep::Double => self.double_press(),
        }
    }

    fn hit(&self) -> Option<Hit> {
        let (x, y) = self.grid.pointer.get();
        self.with_book(|book| book.view.hit(x, y))
    }

    fn press(&self, extend: bool, control: bool, caret: usize) {
        let Some(hit) = self.hit() else { return };
        let hit = match hit {
            Hit::Filter(row, column) if self.can_point(caret) => Hit::Cell(row, column),
            hit => hit,
        };
        if let (Hit::Cell(row, column), true) = (hit, self.can_point(caret)) {
            self.grid.drag.set(Drag::Point { row, column });
            self.point_at(Area::cell(row, column), caret);
            return self.glide();
        }
        self.commit_entry();
        if let (Hit::Cell(row, column), true) = (hit, control) {
            if self.follow_link((row, column)) {
                return;
            }
        }
        let drag = match hit {
            Hit::Filter(row, column) => {
                self.with_book(|book| book.view.pick(&book.document, row, column));
                self.show_place();
                return self.act(Act::Full, "Lọc");
            }
            Hit::Corner => {
                self.pick_all();
                Drag::None
            }
            Hit::Cell(row, column) => {
                self.with_book(|book| if extend { book.view.extend_to(&book.document, row, column) } else { book.view.pick(&book.document, row, column) });
                Drag::Cells
            }
            Hit::Row(row) => Drag::Rows(self.pick_lines(Axis::Rows, row, extend)),
            Hit::Column(column) => Drag::Columns(self.pick_lines(Axis::Columns, column, extend)),
            Hit::RowEdge(index) => self.start_resize(Axis::Rows, index),
            Hit::ColumnEdge(index) => self.start_resize(Axis::Columns, index),
            Hit::FillHandle => Drag::Fill,
        };
        self.grid.drag.set(drag);
        self.show_place();
        self.glide();
    }

    fn start_resize(&self, axis: Axis, index: u32) -> Drag {
        let (x, y) = self.grid.pointer.get();
        let from = if axis == Axis::Columns { x } else { y };
        self.with_book(|book| Drag::Resize { axis, index, from, size: book.view.line_size(axis, index) }).unwrap_or_default()
    }

    pub(super) fn pick_all(&self) {
        self.with_book(|book| {
            if let Ok(sheet) = book.document.sheet(&book.view.sheet) {
                let area = Area::new(0, 0, sheet.row_count - 1, sheet.column_count - 1);
                book.view.pick_area(&book.document, area);
            }
        });
        self.show_place();
    }

    pub(super) fn pick_lines(&self, axis: Axis, index: u32, extend: bool) -> u32 {
        let first = self.with_book(|book| {
            let active = book.view.picked.active;
            let first = match (extend, axis) {
                (false, _) => index,
                (true, Axis::Rows) => active.0,
                (true, Axis::Columns) => active.1,
            };
            if let Ok(sheet) = book.document.sheet(&book.view.sheet) {
                let area = match axis {
                    Axis::Rows => Area::new(first, 0, index, sheet.column_count - 1),
                    Axis::Columns => Area::new(0, first, sheet.row_count - 1, index),
                };
                book.view.pick_area(&book.document, area);
                book.view.picked.active = if axis == Axis::Rows { (first, 0) } else { (0, first) };
            }
            first
        });
        self.show_place();
        first.unwrap_or(index)
    }

    fn open_context(&self) {
        let Some(hit) = self.hit() else { return };
        self.commit_entry();
        let picked = self.with_book(|book| book.view.picked.area).unwrap_or(Area::cell(0, 0));
        let popup = match hit {
            Hit::Row(row) | Hit::RowEdge(row) => {
                if !(picked.left == 0 && picked.contains(row, picked.right)) {
                    self.pick_lines(Axis::Rows, row, false);
                }
                Popup::OnRow
            }
            Hit::Column(column) | Hit::ColumnEdge(column) => {
                if !(picked.top == 0 && picked.contains(picked.bottom, column)) {
                    self.pick_lines(Axis::Columns, column, false);
                }
                Popup::OnColumn
            }
            Hit::Cell(row, column) | Hit::Filter(row, column) if !picked.contains(row, column) => {
                self.with_book(|book| book.view.pick(&book.document, row, column));
                Popup::OnCell
            }
            Hit::Corner => {
                self.pick_all();
                Popup::OnCell
            }
            Hit::Cell(..) | Hit::Filter(..) | Hit::FillHandle => Popup::OnCell,
        };
        self.show_place();
        self.fill_popup(popup);
    }

    fn drag_along(&self) {
        let (x, y) = self.grid.pointer.get();
        let drag = self.grid.drag.get();
        if let Drag::Resize { axis, .. } = drag {
            let sheets = self.sheets();
            return if axis == Axis::Columns { sheets.set_guide_x(x) } else { sheets.set_guide_y(y) };
        }
        let Some((row, column)) = self.with_book(|book| book.view.cell_at(x, y)) else { return };
        match drag {
            Drag::None | Drag::Resize { .. } => return,
            Drag::Cells => {
                self.with_book(|book| book.view.extend_to(&book.document, row, column));
            }
            Drag::Rows(first) => self.drag_lines(Axis::Rows, first, row),
            Drag::Columns(first) => self.drag_lines(Axis::Columns, first, column),
            Drag::Fill => {
                self.with_book(|book| book.view.filling = Some(fill_target(book.view.picked.area, row, column)));
                return self.paint_soon();
            }
            Drag::Point { row: top, column: left } => return self.point_at(Area::new(top, left, row, column), 0),
        }
        self.show_place();
    }

    fn drag_lines(&self, axis: Axis, first: u32, index: u32) {
        self.with_book(|book| book.view.picked.active = if axis == Axis::Rows { (first, 0) } else { (0, first) });
        self.pick_lines(axis, index, true);
    }

    fn glide(&self) {
        self.grid.gliding.start(TimerMode::Repeated, GLIDE_TICK, || Self::with_current(Self::glide_on));
    }

    fn glide_on(&self) {
        let (drag, (x, y), (width, height)) = (self.grid.drag.get(), self.grid.pointer.get(), self.grid.size.get());
        if matches!(drag, Drag::None | Drag::Resize { .. }) {
            return self.grid.gliding.stop();
        }
        let zoom = self.with_book(|book| book.view.zoom()).unwrap_or(1.0);
        let beyond = |at: f32, start: f32, end: f32| f64::from(if at < start { at - start } else { (at - end).max(0.0) }) * GLIDE_SHARE;
        let across = if matches!(drag, Drag::Rows(_)) { 0.0 } else { beyond(x, HEADER_WIDTH * zoom, width) };
        let down = if matches!(drag, Drag::Columns(_)) { 0.0 } else { beyond(y, HEADER_HEIGHT * zoom, height) };
        if across != 0.0 || down != 0.0 {
            self.with_book(|book| book.view.scroll_by(across, down));
            self.drag_along();
            self.show_scroll();
        }
    }

    fn release(&self, plain_copy: bool) {
        self.grid.gliding.stop();
        match self.grid.drag.take() {
            Drag::Resize { axis, index, from, size } => self.finish_resize(axis, index, from, size),
            Drag::Fill => self.finish_fill(plain_copy),
            Drag::Cells | Drag::Rows(_) | Drag::Columns(_) => self.brush_over(),
            Drag::Point { .. } => {
                self.with_book(|book| book.view.outlined = None);
                self.paint_soon();
            }
            Drag::None => {}
        }
    }

    fn finish_resize(&self, axis: Axis, index: u32, from: f32, size: f64) {
        let sheets = self.sheets();
        sheets.set_guide_x(-1.0);
        sheets.set_guide_y(-1.0);
        let (x, y) = self.grid.pointer.get();
        let moved = if axis == Axis::Columns { x - from } else { y - from };
        if moved == 0.0 {
            return;
        }
        let zoom = self.with_book(|book| book.view.zoom()).unwrap_or(1.0);
        let wanted = (size + f64::from(moved / zoom)).max(LEAST_SIZE).round();
        self.edit(|document, sheet, picked| {
            let area = picked.area;
            let (first, last, whole) = match axis {
                Axis::Columns => (area.left, area.right, area.rows() == document.sheet(sheet)?.row_count),
                Axis::Rows => (area.top, area.bottom, area.columns() == document.sheet(sheet)?.column_count),
            };
            let lines = if whole && (first..=last).contains(&index) { first..=last } else { index..=index };
            document.set_size(sheet, axis, lines, Some(wanted))
        });
    }

    fn finish_fill(&self, plain_copy: bool) {
        let Some(Some(target)) = self.with_book(|book| book.view.filling.take()) else { return };
        let filled = self.edit(|document, sheet, picked| {
            if target != picked.area {
                document.fill(sheet, picked.area, target, !plain_copy)?;
            }
            Ok(())
        });
        if filled.is_some() {
            self.with_book(|book| {
                let active = book.view.picked.active;
                book.view.pick_area(&book.document, target);
                book.view.picked.active = active;
            });
        }
        self.show_place();
    }

    fn brush_over(&self) {
        let Some(brush) = self.grid.brush.take() else { return };
        self.edit(|document, sheet, picked| document.paste(&brush, sheet, picked.area, Paste::Formats));
    }

    fn double_press(&self) {
        match self.hit() {
            Some(Hit::ColumnEdge(column)) => self.fit(Axis::Columns, column..=column),
            Some(Hit::RowEdge(row)) => self.fit(Axis::Rows, row..=row),
            Some(Hit::Cell(..)) if !self.is_typing() => {
                self.grid.drag.take();
                self.start_entry(Mode::Edit);
            }
            Some(Hit::FillHandle) => self.fill_beside(),
            _ => {}
        }
    }

    pub(super) fn hover(&self, x: f32, y: f32, control: bool) {
        let hit = self.with_book(|book| book.view.hit(x, y));
        let leads = |row, column| control && self.with_book(|book| book.document.link_at(&book.view.sheet, row, column).is_some()) == Some(true);
        self.sheets().set_cursor(match hit {
            Some(Hit::ColumnEdge(_)) => GridCursor::Column,
            Some(Hit::RowEdge(_)) => GridCursor::Row,
            Some(Hit::FillHandle) => GridCursor::Handle,
            Some(Hit::Filter(..)) => GridCursor::Hand,
            Some(Hit::Cell(row, column)) if leads(row, column) => GridCursor::Hand,
            _ => GridCursor::Cell,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filling_grows_along_the_longer_way_only() {
        let source = Area::new(2, 2, 3, 3);
        assert_eq!(fill_target(source, 9, 4), Area::new(2, 2, 9, 3));
        assert_eq!(fill_target(source, 3, 8), Area::new(2, 2, 3, 8));
        assert_eq!(fill_target(source, 0, 2), Area::new(0, 2, 3, 3));
        assert_eq!(fill_target(source, 2, 3), source);
    }
}
