use crate::document::Document;
use crate::editing::Editing;
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::gestures::Pointer;
use crate::table::TableLayout;
use crate::table_edits::{CellChange, CellLook, TableChange};
use crate::table_grid::{CellRange, TableGrid};
use crate::typing::TextChange;
use crate::view::View;
use office_paint::{Fonts, Rect, Selection};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CellSpot {
    pub at: (usize, usize),
    pub corner: (usize, usize),
}

impl CellSpot {
    pub fn one(at: (usize, usize)) -> Self {
        Self { at, corner: at }
    }

    pub fn is_many(self) -> bool {
        self.at != self.corner
    }

    fn range(self) -> CellRange {
        CellRange { top: self.at.0.min(self.corner.0), left: self.at.1.min(self.corner.1), bottom: self.at.0.max(self.corner.0), right: self.at.1.max(self.corner.1) }
    }
}

fn cell_change(change: &TextChange) -> Option<CellChange> {
    Some(match change {
        TextChange::Bold(on) => CellChange::Bold(*on),
        TextChange::Color(color) => CellChange::Ink(*color),
        TextChange::Size(size) => CellChange::Size(*size),
        TextChange::Font(font) => CellChange::Font(font.clone()),
        TextChange::Align(align) => CellChange::Align(*align),
        TextChange::Vertical(vertical) => CellChange::Vertical(*vertical),
        _ => return None,
    })
}

impl View {
    fn cell_under(&self, element: &Element, fonts: &mut Fonts, pointer: Pointer) -> Option<(usize, usize)> {
        let area = self.area_of(element);
        let (x, y) = self.unturned(element, pointer.x, pointer.y);
        TableLayout::of(element, fonts, self.page())?.cell_at((x - area.x) / self.zoom(), (y - area.y) / self.zoom())
    }

    pub fn cells(&self, document: &Document) -> Option<(ElementId, CellRange)> {
        let editing = self.editing.as_ref()?;
        let grid = TableGrid::of(document.element(self.slide, &editing.id).ok()?).ok()?;
        Some((editing.id.clone(), grid.whole(editing.cell?.range())))
    }

    pub fn cell_look(&self, document: &Document) -> Option<CellLook> {
        let (id, range) = self.cells(document).or_else(|| Some((self.single(document).filter(|element| element.kind == Kind::Table)?.id.clone(), CellRange::cell(0, 0))))?;
        document.cell_look(self.slide, &id, (range.top, range.left)).ok()
    }

    pub fn begin_cell(&mut self, document: &mut Document, fonts: &mut Fonts, id: &ElementId, at: (usize, usize)) -> Result<(), SlideError> {
        let element = document.element(self.slide, id)?;
        if element.is_locked() {
            return Err(SlideError::NotEditable);
        }
        let whole = TableGrid::of(element)?.whole(CellRange::cell(at.0, at.1));
        let at = (whole.top, whole.left);
        let body = TableLayout::of(element, fonts, self.page()).and_then(|layout| layout.body(at)).ok_or(SlideError::NotEditable)?;
        document.close_group();
        self.select(vec![id.clone()]);
        self.editing = Some(Editing { id: id.clone(), selection: Selection::from_byte_index(body.block.layout(), body.text.len(), Default::default()), cell: Some(CellSpot::one(at)) });
        Ok(())
    }

    pub fn begin_first_cell(&mut self, document: &mut Document, fonts: &mut Fonts) -> Result<bool, SlideError> {
        let Some(id) = self.single(document).filter(|element| element.kind == Kind::Table).map(|element| element.id.clone()) else { return Ok(false) };
        self.begin_cell(document, fonts, &id, (0, 0))?;
        Ok(true)
    }

    pub(crate) fn press_cell(&mut self, document: &mut Document, fonts: &mut Fonts, id: &ElementId, pointer: Pointer) -> Result<bool, SlideError> {
        let Some(cell) = self.cell_under(document.element(self.slide, id)?, fonts, pointer) else { return Ok(false) };
        let now = self.editing.as_ref().and_then(|editing| editing.cell);
        if pointer.extend {
            self.stretch_cells(cell);
            return Ok(true);
        }
        if now != Some(CellSpot::one(cell)) {
            self.begin_cell(document, fonts, id, cell)?;
        }
        Ok(false)
    }

    pub(crate) fn drag_cell(&mut self, document: &Document, fonts: &mut Fonts, pointer: Pointer) -> Result<bool, SlideError> {
        let Some((id, spot)) = self.editing.as_ref().and_then(|editing| Some((editing.id.clone(), editing.cell?))) else { return Ok(false) };
        let Some(cell) = self.cell_under(document.element(self.slide, &id)?, fonts, pointer) else { return Ok(true) };
        self.stretch_cells(cell);
        Ok(spot.is_many() || cell != spot.at)
    }

    fn stretch_cells(&mut self, corner: (usize, usize)) {
        if let Some(spot) = self.editing.as_mut().and_then(|editing| editing.cell.as_mut()) {
            spot.corner = corner;
        }
    }

    pub fn next_cell(&mut self, document: &mut Document, fonts: &mut Fonts, backwards: bool) -> Result<bool, SlideError> {
        let Some((id, range)) = self.cells(document) else { return Ok(false) };
        let grid = TableGrid::of(document.element(self.slide, &id)?)?;
        let all: Vec<(usize, usize)> = CellRange { top: 0, left: 0, bottom: grid.rows() - 1, right: grid.columns() - 1 }.cells().filter(|(row, column)| {
            let whole = grid.whole(CellRange::cell(*row, *column));
            (whole.top, whole.left) == (*row, *column)
        }).collect();
        let at = all.iter().position(|cell| *cell == (range.top, range.left)).unwrap_or(0);
        let next = if backwards { at.checked_sub(1) } else { Some(at + 1) };
        if next == Some(all.len()) {
            document.change_table(self.slide, &id, range, TableChange::RowBelow)?;
            self.begin_cell(document, fonts, &id, (grid.rows(), 0))?;
        } else if let Some(cell) = next.and_then(|next| all.get(next)) {
            self.begin_cell(document, fonts, &id, *cell)?;
        }
        Ok(true)
    }

    pub fn change_table(&mut self, document: &mut Document, fonts: &mut Fonts, change: TableChange) -> Result<bool, SlideError> {
        let Some((id, range)) = self.cells(document) else { return Ok(false) };
        if !document.change_table(self.slide, &id, range, change)? {
            return Ok(false);
        }
        let shift = |same: TableChange| usize::from(change == same);
        self.begin_cell(document, fonts, &id, (range.top + shift(TableChange::RowBelow), range.left + shift(TableChange::ColumnRight)))?;
        Ok(true)
    }

    pub fn change_cells(&self, document: &mut Document, change: &CellChange) -> Result<bool, SlideError> {
        let picked = self.cells(document).or_else(|| {
            let table = self.single(document).filter(|element| element.kind == Kind::Table)?;
            let grid = TableGrid::of(table).ok()?;
            Some((table.id.clone(), CellRange { top: 0, left: 0, bottom: grid.rows() - 1, right: grid.columns() - 1 }))
        });
        let Some((id, range)) = picked else { return Ok(false) };
        document.change_cells(self.slide, &id, range, change)?;
        Ok(true)
    }

    pub(crate) fn format_cells(&self, document: &mut Document, change: &TextChange) -> Result<bool, SlideError> {
        match cell_change(change) {
            Some(change) => self.change_cells(document, &change),
            None => Ok(self.cells(document).is_some()),
        }
    }

    pub(crate) fn clear_cells(&mut self, document: &mut Document) -> Result<bool, SlideError> {
        let Some(editing) = self.editing.as_ref().filter(|editing| editing.cell.is_some_and(CellSpot::is_many)) else { return Ok(false) };
        let id = editing.id.clone();
        let Some((_, range)) = self.cells(document) else { return Ok(false) };
        document.clear_cells(self.slide, &id, range)?;
        Ok(true)
    }

    pub(crate) fn picked_cells(&self, document: &Document, fonts: &mut Fonts) -> Option<Rect> {
        self.editing.as_ref()?.cell.filter(|spot| spot.is_many())?;
        let (id, range) = self.cells(document)?;
        let element = document.element(self.slide, &id).ok()?;
        let (area, zoom) = (self.area_of(element), self.zoom());
        let place = TableLayout::of(element, fonts, self.page())?.area(range);
        Some(Rect::new(area.x + place.x * zoom, area.y + place.y * zoom, place.width * zoom, place.height * zoom))
    }
}
