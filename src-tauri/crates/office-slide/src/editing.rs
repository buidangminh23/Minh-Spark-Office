use crate::cells::CellSpot;
use crate::document::Document;
use crate::element::ElementId;
use crate::error::SlideError;
use crate::gestures::Pointer;
use crate::table::TableLayout;
use crate::text::TextBody;
use crate::view::View;
use office_paint::{BoundingBox, Cursor, Fonts, Rect, Selection};
use unicode_segmentation::UnicodeSegmentation;

const CARET_WIDTH: f32 = 1.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Left,
    Right,
    Up,
    Down,
    WordLeft,
    WordRight,
    LineStart,
    LineEnd,
    TextStart,
    TextEnd,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Erase {
    Before,
    After,
    WordBefore,
    WordAfter,
}

pub(crate) struct Editing {
    pub id: ElementId,
    pub selection: Selection,
    pub cell: Option<CellSpot>,
}

fn zoomed(spot: Rect, area: Rect, zoom: f32) -> Rect {
    Rect::new(area.x + spot.x * zoom, area.y + spot.y * zoom, spot.width * zoom, spot.height * zoom)
}

fn is_mark(letter: char) -> bool {
    matches!(letter, '\u{300}'..='\u{36F}')
}

fn before(text: &str, at: usize) -> usize {
    match text[..at].chars().next_back() {
        Some(mark) if is_mark(mark) => at - mark.len_utf8(),
        _ => text[..at].grapheme_indices(true).next_back().map_or(0, |(index, _)| index),
    }
}

fn after(text: &str, at: usize) -> usize {
    text[at..].graphemes(true).next().map_or(at, |letter| at + letter.len())
}

fn plain(text: &str) -> String {
    text.replace("\r\n", "\n").chars().map(|letter| if letter == '\r' { '\n' } else { letter }).filter(|letter| matches!(letter, '\n' | '\t') || !letter.is_control()).collect()
}

fn moved(selection: Selection, body: &TextBody, motion: Motion, extend: bool) -> Selection {
    let layout = body.block.layout();
    match motion {
        Motion::Left => selection.previous_visual(layout, extend),
        Motion::Right => selection.next_visual(layout, extend),
        Motion::Up => body.block.step_line(&selection, false, extend),
        Motion::Down => body.block.step_line(&selection, true, extend),
        Motion::WordLeft => selection.previous_visual_word(layout, extend),
        Motion::WordRight => selection.next_visual_word(layout, extend),
        Motion::LineStart => selection.line_start(layout, extend),
        Motion::LineEnd => selection.line_end(layout, extend),
        Motion::TextStart | Motion::TextEnd => {
            let index = if motion == Motion::TextStart { 0 } else { body.text.len() };
            let focus = Cursor::from_byte_index(layout, index, Default::default());
            if extend { selection.extend(focus) } else { Selection::new(focus, focus) }
        }
    }
}

impl View {
    pub fn is_editing(&self) -> bool {
        self.editing.is_some()
    }

    pub(crate) fn body(&self, document: &Document, fonts: &mut Fonts, id: &ElementId) -> Result<TextBody, SlideError> {
        let element = document.element(self.slide, id)?;
        let cell = self.editing.as_ref().filter(|editing| editing.id == *id).and_then(|editing| editing.cell);
        let body = match cell {
            Some(cell) => TableLayout::of(element, fonts, self.page()).and_then(|layout| layout.body(cell.at)),
            None => TextBody::of(element, fonts, self.page(), true),
        };
        body.ok_or(SlideError::NotEditable)
    }

    fn edited(&self, document: &Document, fonts: &mut Fonts) -> Result<Option<(ElementId, Selection, TextBody)>, SlideError> {
        let Some(editing) = &self.editing else { return Ok(None) };
        let body = self.body(document, fonts, &editing.id)?;
        let selection = editing.selection.refresh(body.block.layout());
        Ok(Some((editing.id.clone(), selection, body)))
    }

    fn keep(&mut self, id: ElementId, selection: Selection) {
        let cell = self.editing.as_ref().and_then(|editing| editing.cell).map(|cell| CellSpot::one(cell.at));
        self.editing = Some(Editing { id, selection, cell });
    }

    pub fn begin_text(&mut self, document: &mut Document, fonts: &mut Fonts, id: &ElementId) -> Result<(), SlideError> {
        let element = document.element(self.slide, id)?;
        if element.is_locked() {
            return Err(SlideError::NotEditable);
        }
        self.editing = None;
        let body = self.body(document, fonts, id)?;
        document.close_group();
        self.select(vec![id.clone()]);
        self.keep(id.clone(), Selection::from_byte_index(body.block.layout(), body.text.len(), Default::default()));
        Ok(())
    }

    pub fn end_text(&mut self, document: &mut Document) {
        document.close_group();
        self.editing = None;
    }

    fn point_in(&self, document: &Document, id: &ElementId, body: &TextBody, pointer: Pointer) -> Result<(f32, f32), SlideError> {
        let element = document.element(self.slide, id)?;
        let area = self.area_of(element);
        let (x, y) = self.unturned(element, pointer.x, pointer.y);
        Ok(body.inside((x - area.x) / self.zoom(), (y - area.y) / self.zoom()))
    }

    pub(crate) fn place_caret(&mut self, document: &Document, fonts: &mut Fonts, pointer: Pointer) -> Result<(), SlideError> {
        let Some((id, selection, body)) = self.edited(document, fonts)? else { return Ok(()) };
        let (x, y) = self.point_in(document, &id, &body, pointer)?;
        let layout = body.block.layout();
        let selection = match pointer.clicks {
            0 | 1 if pointer.extend => selection.extend_to_point(layout, x, y),
            0 | 1 => Selection::from_point(layout, x, y),
            2 => Selection::word_from_point(layout, x, y),
            _ => Selection::hard_line_from_point(layout, x, y),
        };
        self.keep(id, selection);
        Ok(())
    }

    pub(crate) fn drag_caret(&mut self, document: &Document, fonts: &mut Fonts, pointer: Pointer) -> Result<(), SlideError> {
        if self.drag_cell(document, fonts, pointer)? {
            return Ok(());
        }
        let Some((id, selection, body)) = self.edited(document, fonts)? else { return Ok(()) };
        let (x, y) = self.point_in(document, &id, &body, pointer)?;
        self.keep(id, selection.extend_to_point(body.block.layout(), x, y));
        Ok(())
    }

    pub fn move_caret(&mut self, document: &mut Document, fonts: &mut Fonts, motion: Motion, extend: bool) -> Result<(), SlideError> {
        let Some((id, selection, body)) = self.edited(document, fonts)? else { return Ok(()) };
        document.close_group();
        self.keep(id, moved(selection, &body, motion, extend));
        Ok(())
    }

    pub fn select_text(&mut self, document: &Document, fonts: &mut Fonts, from: usize, to: usize) -> Result<(), SlideError> {
        let Some((id, _, body)) = self.edited(document, fonts)? else { return Ok(()) };
        let cursor = |index: usize| Cursor::from_byte_index(body.block.layout(), index.min(body.text.len()), Default::default());
        self.keep(id, Selection::new(cursor(from), cursor(to)));
        Ok(())
    }

    pub fn select_all_text(&mut self, document: &Document, fonts: &mut Fonts) -> Result<(), SlideError> {
        self.select_text(document, fonts, 0, usize::MAX)
    }

    pub fn text_selection(&self) -> Option<std::ops::Range<usize>> {
        self.editing.as_ref().map(|editing| editing.selection.text_range())
    }

    pub fn selected_text(&self, document: &Document, fonts: &mut Fonts) -> Result<String, SlideError> {
        Ok(self.edited(document, fonts)?.map(|(_, selection, body)| body.text[selection.text_range()].to_owned()).unwrap_or_default())
    }

    fn replace(&mut self, document: &mut Document, fonts: &mut Fonts, range: std::ops::Range<usize>, text: &str) -> Result<(), SlideError> {
        let Some((id, _, body)) = self.edited(document, fonts)? else { return Ok(()) };
        if range.is_empty() && text.is_empty() {
            return Ok(());
        }
        let mut changed = body.text;
        changed.replace_range(range.clone(), text);
        match self.editing.as_ref().and_then(|editing| editing.cell) {
            Some(cell) => document.set_cell(self.slide, &id, cell.at, &changed)?,
            None => document.set_text(self.slide, &id, &changed)?,
        }
        let at = range.start + text.len();
        let body = self.body(document, fonts, &id)?;
        self.keep(id, Selection::from_byte_index(body.block.layout(), at, Default::default()));
        Ok(())
    }

    pub fn type_text(&mut self, document: &mut Document, fonts: &mut Fonts, text: &str) -> Result<(), SlideError> {
        let Some(range) = self.text_selection() else { return Ok(()) };
        self.replace(document, fonts, range, &plain(text))
    }

    pub fn paste_text(&mut self, document: &mut Document, fonts: &mut Fonts, text: &str) -> Result<(), SlideError> {
        document.close_group();
        self.type_text(document, fonts, text)?;
        document.close_group();
        Ok(())
    }

    pub fn cut_text(&mut self, document: &mut Document, fonts: &mut Fonts) -> Result<String, SlideError> {
        let text = self.selected_text(document, fonts)?;
        self.paste_text(document, fonts, "")?;
        Ok(text)
    }

    pub fn erase(&mut self, document: &mut Document, fonts: &mut Fonts, erase: Erase) -> Result<(), SlideError> {
        if self.clear_cells(document)? {
            return Ok(());
        }
        let Some((_, selection, body)) = self.edited(document, fonts)? else { return Ok(()) };
        let range = selection.text_range();
        if !range.is_empty() {
            return self.replace(document, fonts, range, "");
        }
        let (at, layout) = (range.start, body.block.layout());
        let range = match erase {
            Erase::Before => before(&body.text, at)..at,
            Erase::After => at..after(&body.text, at),
            Erase::WordBefore => selection.focus().previous_logical_word(layout).index().min(at)..at,
            Erase::WordAfter => at..selection.focus().next_logical_word(layout).index().max(at),
        };
        self.replace(document, fonts, range, "")
    }

    pub fn caret(&self, document: &Document, fonts: &mut Fonts) -> Result<Option<Rect>, SlideError> {
        if self.editing.as_ref().and_then(|editing| editing.cell).is_some_and(CellSpot::is_many) {
            return Ok(None);
        }
        let Some((id, selection, body)) = self.edited(document, fonts)? else { return Ok(None) };
        let (area, zoom) = (self.area_of(document.element(self.slide, &id)?), self.zoom());
        let caret = body.block.caret(&selection.focus());
        let spot = body.placed(Rect::new(body.x + caret.x0 as f32, body.y + caret.y0 as f32, CARET_WIDTH / zoom, (caret.y1 - caret.y0) as f32));
        Ok(Some(zoomed(spot, area, zoom)))
    }

    pub(crate) fn selected_lines(&self, document: &Document, fonts: &mut Fonts) -> Result<Vec<Rect>, SlideError> {
        let Some((id, selection, body)) = self.edited(document, fonts)? else { return Ok(Vec::new()) };
        let (area, zoom) = (self.area_of(document.element(self.slide, &id)?), self.zoom());
        let place = |line: &BoundingBox| zoomed(body.placed(Rect::new(body.x + line.x0 as f32, body.y + line.y0 as f32, (line.x1 - line.x0) as f32, (line.y1 - line.y0) as f32)), area, zoom);
        Ok(body.block.selected(&selection).iter().map(place).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_combining_mark_is_removed_before_its_letter() {
        let text = "ma\u{302}\u{301}t";
        let at = text.len() - 1;
        assert_eq!(&text[..before(text, at)], "ma\u{302}");
        assert_eq!(before("một 👨‍👩‍👧", "một 👨‍👩‍👧".len()), "một ".len());
        assert_eq!(after("ệ1", 0), "ệ".len());
    }
}
