use crate::app::App;
use office_sheet::{quoted_sheet, references, shifted, Area, Move, SheetError, SheetId};
use std::ops::Range;

const BEFORE_REFERENCE: &[char] = &['=', '+', '-', '*', '/', '^', '&', '(', ',', ';', '<', '>', ':'];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Mode {
    Replace,
    Edit,
}

pub(crate) struct Typing {
    pub sheet: SheetId,
    pub area: Area,
    pub mode: Mode,
    before: String,
    pointed: Option<Range<usize>>,
}

fn takes_reference(text: &str, caret: usize) -> bool {
    text.starts_with('=') && text.get(..caret).is_some_and(|before| before.trim_end().ends_with(BEFORE_REFERENCE))
}

fn toggled(reference: &str) -> String {
    let Some((column, row)) = reference.trim_start_matches('$').find(|letter: char| letter == '$' || letter.is_ascii_digit()).map(|split| reference.trim_start_matches('$').split_at(split)) else { return reference.to_owned() };
    let (fixed_column, fixed_row, row) = (reference.starts_with('$'), row.starts_with('$'), row.trim_start_matches('$'));
    match (fixed_column, fixed_row) {
        (false, false) => format!("${column}${row}"),
        (true, true) => format!("{column}${row}"),
        (false, true) => format!("${column}{row}"),
        (true, false) => format!("{column}{row}"),
    }
}

fn cycled(reference: &str) -> String {
    let (sheet, cells) = reference.rfind('!').map_or(("", reference), |mark| reference.split_at(mark + 1));
    let cells: Vec<String> = cells.split(':').map(toggled).collect();
    format!("{sheet}{}", cells.join(":"))
}

fn spread(text: &str, from: Area, row: u32, column: u32) -> String {
    if text.starts_with('=') { shifted(text, i64::from(row) - i64::from(from.top), i64::from(column) - i64::from(from.left)) } else { text.to_owned() }
}

impl App {
    pub(crate) fn is_typing(&self) -> bool {
        self.grid.typing.borrow().is_some()
    }

    pub(super) fn typing_mode(&self) -> Option<Mode> {
        self.grid.typing.borrow().as_ref().map(|typing| typing.mode)
    }

    pub(super) fn start_entry(&self, mode: Mode) {
        if self.is_typing() {
            return;
        }
        let place = self.with_book(|book| {
            let (row, column) = book.view.picked.active;
            (book.view.sheet.clone(), book.active_area(), book.document.editable_at(&book.view.sheet, row, column))
        });
        let Some((sheet, area, before)) = place else { return };
        let sheets = self.sheets();
        if mode == Mode::Edit {
            sheets.set_typed(before.as_str().into());
            sheets.set_entry(before.as_str().into());
            self.put_caret(before.len());
        }
        self.with_book(|book| book.view.reveal(area.top, area.left));
        self.grid.typing.replace(Some(Typing { sheet, area, mode, before, pointed: None }));
        self.show_place();
    }

    pub(super) fn entry_edited(&self) {
        if !self.is_typing() {
            self.start_entry(Mode::Replace);
        }
        if let Some(typing) = self.grid.typing.borrow_mut().as_mut() {
            typing.pointed = None;
        }
    }

    fn put_caret(&self, at: usize) {
        let sheets = self.sheets();
        sheets.set_caret_at(at as i32);
        sheets.set_caret_turn(sheets.get_caret_turn().wrapping_add(1));
    }

    fn write_entry(&self, text: &str, caret: usize) {
        let sheets = self.sheets();
        sheets.set_typed(text.into());
        sheets.set_entry(text.into());
        self.put_caret(caret);
    }

    pub(super) fn insert_in_entry(&self, piece: &str, caret: usize) {
        let mut text = self.sheets().get_entry().to_string();
        if text.is_char_boundary(caret) {
            text.insert_str(caret, piece);
            self.write_entry(&text, caret + piece.len());
        }
    }

    pub(crate) fn commit_entry(&self) {
        self.commit_title();
        let Some(typing) = self.grid.typing.take() else { return };
        let text = self.sheets().get_entry();
        self.leave_entry(&typing);
        if text != typing.before {
            let (sheet, area) = (typing.sheet, typing.area);
            self.edit(|document, _, _| document.type_text(&sheet, area.top, area.left, &text));
        } else {
            self.show_book();
        }
    }

    pub(super) fn commit_everywhere(&self) {
        let Some(typing) = self.grid.typing.take() else { return };
        let text = self.sheets().get_entry().to_string();
        self.leave_entry(&typing);
        self.edit(|document, sheet, picked| {
            let area = super::cells::within_used(document, sheet, picked.area)?;
            document.type_all(sheet, area, area.cells().map(|(row, column)| (row, column, spread(&text, typing.area, row, column))).collect())
        });
    }

    fn leave_entry(&self, typing: &Typing) {
        let shown = self.with_book(|book| {
            if book.view.sheet == typing.sheet {
                return Ok::<(), SheetError>(());
            }
            book.view.show(&book.document, typing.sheet.clone())?;
            book.view.pick(&book.document, typing.area.top, typing.area.left);
            Ok(())
        });
        if let Some(Err(error)) = shown {
            eprintln!("sheet: {error}");
        }
        let editor = self.editor();
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
    }

    pub(super) fn cancel_entry(&self) {
        let Some(typing) = self.grid.typing.take() else { return };
        self.leave_entry(&typing);
        self.show_book();
    }

    pub(super) fn commit_and_go(&self, step: Move) {
        self.commit_entry();
        self.with_book(|book| {
            book.view.advance(&book.document, step);
            let (row, column) = book.view.picked.active;
            book.view.reveal(row, column);
        });
        self.show_place();
    }

    pub(super) fn can_point(&self, caret: usize) -> bool {
        let typing = self.grid.typing.borrow();
        let Some(typing) = typing.as_ref() else { return false };
        typing.pointed.is_some() || takes_reference(&self.sheets().get_entry(), caret)
    }

    pub(super) fn point_at(&self, area: Area, caret: usize) {
        let named = self.with_book(|book| (book.view.sheet.clone(), book.document.sheet(&book.view.sheet).map(|sheet| quoted_sheet(&sheet.name)).unwrap_or_default()));
        let Some((sheet, name)) = named else { return };
        let mut text = self.sheets().get_entry().to_string();
        let end = {
            let mut typing = self.grid.typing.borrow_mut();
            let Some(typing) = typing.as_mut() else { return };
            let place = typing.pointed.clone().unwrap_or(caret..caret);
            let label = if typing.sheet == sheet { area.label() } else { format!("{name}!{}", area.label()) };
            if text.get(place.clone()).is_none() {
                return;
            }
            text.replace_range(place.clone(), &label);
            typing.pointed = Some(place.start..place.start + label.len());
            place.start + label.len()
        };
        self.with_book(|book| book.view.outlined = Some((sheet, area)));
        self.write_entry(&text, end);
        self.paint_soon();
    }

    pub(super) fn cycle_reference(&self, caret: usize) {
        let mut text = self.sheets().get_entry().to_string();
        let Some(reference) = references(&text).into_iter().find(|reference| (reference.text.start..=reference.text.end).contains(&caret)) else { return };
        let next = cycled(&text[reference.text.clone()]);
        let end = reference.text.start + next.len();
        text.replace_range(reference.text, &next);
        self.write_entry(&text, end);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f4_walks_through_the_four_kinds_of_reference() {
        let mut reference = "'Lương 12'!B2:C10".to_owned();
        let mut seen = Vec::new();
        for _ in 0..4 {
            reference = cycled(&reference);
            seen.push(reference.clone());
        }
        assert_eq!(seen, ["'Lương 12'!$B$2:$C$10", "'Lương 12'!B$2:C$10", "'Lương 12'!$B2:$C10", "'Lương 12'!B2:C10"]);
    }

    #[test]
    fn a_click_adds_a_reference_only_where_the_formula_expects_one() {
        assert!(takes_reference("=SUM(", 5));
        assert!(takes_reference("=A1 + ", 6));
        assert!(!takes_reference("=A1", 3));
        assert!(!takes_reference("tổng=", 6));
    }
}
