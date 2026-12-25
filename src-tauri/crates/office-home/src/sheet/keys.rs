use super::entry::Mode;
use crate::app::App;
use crate::{Act, Popup};
use office_sheet::{Axis, Move};
use slint::platform::Key;
use slint::SharedString;

const GRID_MENU_X: f32 = 120.0;
const GRID_MENU_Y: f32 = 300.0;

#[derive(Clone, Copy)]
pub(super) struct Press {
    pub control: bool,
    pub shift: bool,
    pub alt: bool,
    pub caret: usize,
}

fn special(text: &str, key: Key) -> bool {
    text == SharedString::from(key).as_str()
}

fn arrow(text: &str) -> Option<(Move, Move)> {
    [
        (Key::UpArrow, (Move::Up, Move::UpEdge)),
        (Key::DownArrow, (Move::Down, Move::DownEdge)),
        (Key::LeftArrow, (Move::Left, Move::LeftEdge)),
        (Key::RightArrow, (Move::Right, Move::RightEdge)),
    ]
    .into_iter()
    .find_map(|(key, moves)| special(text, key).then_some(moves))
}

fn travel(text: &str, press: Press) -> Option<Move> {
    if let Some((step, edge)) = arrow(text) {
        return Some(if press.control { edge } else { step });
    }
    if special(text, Key::Home) {
        return Some(if press.control { Move::SheetStart } else { Move::RowStart });
    }
    if special(text, Key::End) {
        return Some(if press.control { Move::SheetEnd } else { Move::RightEdge });
    }
    if special(text, Key::PageUp) {
        return Some(Move::PageUp);
    }
    special(text, Key::PageDown).then_some(Move::PageDown)
}

fn control_act(text: &str, shift: bool) -> Option<(Act, &'static str)> {
    let letter = text.to_lowercase();
    let act = match (letter.as_str(), shift) {
        ("z", false) => Act::Undo,
        ("z", true) | ("y", false) => Act::Redo,
        ("c", false) => Act::Copy,
        ("x", false) => Act::Cut,
        ("v", false) => Act::Paste,
        ("v", true) => Act::PasteValues,
        ("b" | "2", false) => Act::Bold,
        ("i" | "3", false) => Act::Italic,
        ("u" | "4", false) => Act::Underline,
        ("5", false) => Act::Strike,
        ("d", false) => Act::FillDown,
        ("r", false) => Act::FillRight,
        ("f" | "h", false) => Act::Find,
        ("1" | "k" | "p" | "o", false) => Act::Full,
        ("9", false) => Act::HideRows,
        ("0", false) => Act::HideColumns,
        ("9" | "(", true) => Act::ShowRows,
        ("0" | ")", true) => Act::ShowColumns,
        _ => return number_act(&letter, shift),
    };
    Some((act, ""))
}

fn number_act(text: &str, shift: bool) -> Option<(Act, &'static str)> {
    if !shift {
        return None;
    }
    Some(match text {
        "`" | "~" => (Act::Number, "General"),
        "1" | "!" => (Act::Number, "#,##0.00"),
        "2" | "@" => (Act::Number, "hh:mm"),
        "3" | "#" => (Act::Number, "dd/mm/yyyy"),
        "4" | "$" => (Act::Number, "#,##0 \"₫\""),
        "5" | "%" => (Act::Number, "0%"),
        "6" | "^" => (Act::Number, "0.00E+00"),
        "7" | "&" => (Act::Border, "outside"),
        "-" | "_" => (Act::Border, "none"),
        _ => return None,
    })
}

impl App {
    pub(super) fn key(&self, text: &str, press: Press) -> bool {
        if press.control && text.eq_ignore_ascii_case("s") {
            self.act(Act::Save, "");
            return true;
        }
        if self.is_typing() { self.key_while_typing(text, press) } else { self.key_on_grid(text, press) }
    }

    fn key_while_typing(&self, text: &str, press: Press) -> bool {
        if special(text, Key::Escape) {
            self.cancel_entry();
        } else if special(text, Key::Return) && press.alt {
            self.insert_in_entry("\n", press.caret);
        } else if special(text, Key::Return) && press.control {
            self.commit_everywhere();
        } else if special(text, Key::Return) {
            self.commit_and_go(if press.shift { Move::Up } else { Move::Down });
        } else if special(text, Key::Backtab) || (special(text, Key::Tab) && press.shift) {
            self.commit_and_go(Move::Left);
        } else if special(text, Key::Tab) {
            self.commit_and_go(Move::Right);
        } else if special(text, Key::F4) {
            self.cycle_reference(press.caret);
        } else if let (Some((step, _)), Some(Mode::Replace), false) = (arrow(text), self.typing_mode(), press.shift || press.control || self.sheets().get_entry().starts_with('=')) {
            self.commit_and_go(step);
        } else {
            return false;
        }
        true
    }

    fn key_on_grid(&self, text: &str, press: Press) -> bool {
        if press.control && (special(text, Key::PageUp) || special(text, Key::PageDown)) {
            self.turn_sheet(special(text, Key::PageDown));
            return true;
        }
        if let Some(step) = travel(text, press) {
            self.with_book(|book| book.view.step(&book.document, step, press.shift));
            self.show_place();
            return true;
        }
        if press.control { self.control_key(text, press.shift) } else { self.plain_key(text, press) }
    }

    fn plain_key(&self, text: &str, press: Press) -> bool {
        if special(text, Key::Return) {
            self.commit_and_go(if press.shift { Move::Up } else { Move::Down });
        } else if special(text, Key::Backtab) || (special(text, Key::Tab) && press.shift) {
            self.commit_and_go(Move::Left);
        } else if special(text, Key::Tab) {
            self.commit_and_go(Move::Right);
        } else if special(text, Key::Delete) || special(text, Key::Backspace) {
            self.act(Act::ClearContent, "");
        } else if special(text, Key::Escape) {
            self.drop_marks();
        } else if special(text, Key::F2) {
            self.start_entry(Mode::Edit);
        } else if special(text, Key::F12) {
            self.act(Act::Full, "");
        } else if special(text, Key::F11) && press.shift {
            self.act(Act::AddSheet, "");
        } else if special(text, Key::Menu) {
            self.show_popup(Popup::OnCell, GRID_MENU_X, GRID_MENU_Y);
        } else if text == " " && press.shift {
            self.pick_active_line(Axis::Rows);
        } else if press.alt && matches!(text, "=" | "+") {
            self.act(Act::Total, "SUM");
        } else {
            return false;
        }
        true
    }

    fn control_key(&self, text: &str, shift: bool) -> bool {
        match text {
            " " if !shift => self.pick_active_line(Axis::Columns),
            " " | "a" | "A" => self.pick_all(),
            "=" | "+" => self.insert_like_picked(),
            "-" if !shift => self.delete_like_picked(),
            ";" | ":" => self.type_now(shift),
            "'" | "\"" => self.copy_above(),
            "8" | "*" if shift => self.pick_region(),
            _ => {
                let Some((act, value)) = control_act(text, shift) else { return text.chars().all(|letter| !letter.is_control() && !('\u{e000}'..='\u{f8ff}').contains(&letter)) && !text.is_empty() };
                self.act(act, value);
            }
        }
        true
    }

    fn pick_active_line(&self, axis: Axis) {
        let Some(picked) = self.with_book(|book| book.view.picked) else { return };
        let (first, last) = if axis == Axis::Rows { (picked.area.top, picked.area.bottom) } else { (picked.area.left, picked.area.right) };
        self.pick_lines(axis, first, false);
        self.pick_lines(axis, last, true);
    }

    fn drop_marks(&self) {
        self.grid.clip.take();
        self.grid.brush.take();
        self.with_book(|book| book.view.outlined = None);
        self.show_place();
    }
}
