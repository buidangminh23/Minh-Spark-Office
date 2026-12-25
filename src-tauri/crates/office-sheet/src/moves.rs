use crate::address::Area;
use crate::document::Document;
use crate::view::View;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Move {
    Up,
    Down,
    Left,
    Right,
    UpEdge,
    DownEdge,
    LeftEdge,
    RightEdge,
    RowStart,
    SheetStart,
    SheetEnd,
    PageUp,
    PageDown,
}

impl View {
    pub fn pick(&mut self, document: &Document, row: u32, column: u32) {
        let area = self.whole_merges(document, Area::cell(row, column));
        self.picked.active = if area.is_single() { (row, column) } else { (area.top, area.left) };
        self.picked.area = area;
    }

    pub fn pick_area(&mut self, document: &Document, area: Area) {
        self.picked.active = (area.top, area.left);
        self.picked.area = self.whole_merges(document, area);
    }

    pub fn extend_to(&mut self, document: &Document, row: u32, column: u32) {
        let (top, left) = self.picked.active;
        self.picked.area = self.whole_merges(document, Area::new(top, left, row, column));
    }

    fn whole_merges(&self, document: &Document, area: Area) -> Area {
        let Ok(sheet) = document.sheet(&self.sheet) else { return area };
        let mut area = area;
        loop {
            let grown = sheet.merges.iter().filter(|merge| merge.touches(&area)).fold(area, |area, merge| area.union(merge));
            if grown == area {
                return area;
            }
            area = grown;
        }
    }

    pub fn step(&mut self, document: &Document, step: Move, extend: bool) {
        let (row, column) = if extend { self.far_corner() } else { self.picked.active };
        let origin = if extend { Area::cell(row, column) } else { self.whole_merges(document, Area::cell(row, column)) };
        let (row, column) = self.target(document, step, origin, (row, column));
        if extend { self.extend_to(document, row, column) } else { self.pick(document, row, column) }
        self.reveal(row, column);
    }

    fn far_corner(&self) -> (u32, u32) {
        let (row, column) = self.picked.active;
        let area = self.picked.area;
        (if row == area.top { area.bottom } else { area.top }, if column == area.left { area.right } else { area.left })
    }

    fn target(&self, document: &Document, step: Move, origin: Area, (row, column): (u32, u32)) -> (u32, u32) {
        let last = (self.rows.count() - 1, self.columns.count() - 1);
        let down = |from: u32, forward: bool| self.rows.next_shown(from, forward).unwrap_or(from);
        let across = |from: u32, forward: bool| self.columns.next_shown(from, forward).unwrap_or(from);
        match step {
            Move::Up => (down(origin.top, false), column),
            Move::Down => (down(origin.bottom, true), column),
            Move::Left => (row, across(origin.left, false)),
            Move::Right => (row, across(origin.right, true)),
            Move::UpEdge => (edge(origin.top, 0, |row| self.is_filled(document, row, column)), column),
            Move::DownEdge => (edge(origin.bottom, last.0, |row| self.is_filled(document, row, column)), column),
            Move::LeftEdge => (row, edge(origin.left, 0, |column| self.is_filled(document, row, column))),
            Move::RightEdge => (row, edge(origin.right, last.1, |column| self.is_filled(document, row, column))),
            Move::RowStart => (row, 0),
            Move::SheetStart => self.frozen,
            Move::SheetEnd => document.sheet(&self.sheet).ok().and_then(|sheet| sheet.used()).map_or((0, 0), |used| (used.bottom, used.right)),
            Move::PageUp | Move::PageDown => {
                let page = self.visible().1 / f64::from(self.zoom);
                let from = self.rows.start(row);
                (self.rows.at((from + if step == Move::PageDown { page } else { -page }).max(0.0)), column)
            }
        }
    }

    fn is_filled(&self, document: &Document, row: u32, column: u32) -> bool {
        !document.value_at(&self.sheet, row, column).is_empty()
    }

    pub fn advance(&mut self, document: &Document, step: Move) {
        let area = self.picked.area;
        if area.is_single() || self.whole_merges(document, Area::cell(area.top, area.left)) == area {
            return self.step(document, step, false);
        }
        let (row, column) = self.picked.active;
        self.picked.active = match step {
            Move::Down if row < area.bottom => (row + 1, column),
            Move::Down => (area.top, if column < area.right { column + 1 } else { area.left }),
            Move::Up if row > area.top => (row - 1, column),
            Move::Up => (area.bottom, if column > area.left { column - 1 } else { area.right }),
            Move::Right if column < area.right => (row, column + 1),
            Move::Right => (if row < area.bottom { row + 1 } else { area.top }, area.left),
            Move::Left if column > area.left => (row, column - 1),
            Move::Left => (if row > area.top { row - 1 } else { area.bottom }, area.right),
            _ => return,
        };
        let (row, column) = self.picked.active;
        self.reveal(row, column);
    }
}

fn edge(from: u32, end: u32, filled: impl Fn(u32) -> bool) -> u32 {
    let next = |index: u32| if end > index { index + 1 } else { index - 1 };
    if from == end {
        return from;
    }
    let mut index = next(from);
    if filled(from) && filled(index) {
        while index != end && filled(next(index)) {
            index = next(index);
        }
        return index;
    }
    while index != end && !filled(index) {
        index = next(index);
    }
    index
}
