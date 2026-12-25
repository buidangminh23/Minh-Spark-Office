use super::show_marks::NO_TOOL;
use crate::app::App;
use crate::Act;
use office_slide::{Erase, Motion};
use slint::platform::Key;
use slint::SharedString;

const NUDGE: f64 = 0.5;
const LONG_NUDGE: f64 = 2.0;

fn is(text: &str, key: Key) -> bool {
    text == SharedString::from(key).as_str()
}

fn is_word_key(control: bool, alt: bool) -> bool {
    if cfg!(target_os = "macos") { alt } else { control }
}

fn motion(text: &str, control: bool, alt: bool) -> Option<Motion> {
    let word = is_word_key(control, alt);
    let to_edge = cfg!(target_os = "macos") && control;
    let choices = [
        (Key::LeftArrow, if to_edge { Motion::LineStart } else if word { Motion::WordLeft } else { Motion::Left }),
        (Key::RightArrow, if to_edge { Motion::LineEnd } else if word { Motion::WordRight } else { Motion::Right }),
        (Key::UpArrow, if to_edge { Motion::TextStart } else { Motion::Up }),
        (Key::DownArrow, if to_edge { Motion::TextEnd } else { Motion::Down }),
        (Key::Home, if control { Motion::TextStart } else { Motion::LineStart }),
        (Key::End, if control { Motion::TextEnd } else { Motion::LineEnd }),
    ];
    choices.into_iter().find_map(|(key, motion)| is(text, key).then_some(motion))
}

fn arrow(text: &str) -> Option<(f64, f64)> {
    [(Key::LeftArrow, (-1.0, 0.0)), (Key::RightArrow, (1.0, 0.0)), (Key::UpArrow, (0.0, -1.0)), (Key::DownArrow, (0.0, 1.0))].into_iter().find_map(|(key, step)| is(text, key).then_some(step))
}

const PAGE_KEYS: [(Key, Act); 4] = [(Key::PageUp, Act::PreviousPage), (Key::PageDown, Act::NextPage), (Key::Home, Act::FirstPage), (Key::End, Act::LastPage)];

fn control_tool(text: &str) -> Option<(Act, &'static str)> {
    let tool = match text {
        "p" => return Some((Act::Print, "")),
        "f" => "find",
        "h" => "replace",
        "k" => "link:url",
        _ => return None,
    };
    Some((Act::SlideTool, tool))
}

fn control_act(text: &str, shift: bool) -> Option<(Act, &'static str)> {
    let act = match (text.to_lowercase().as_str(), shift) {
        ("z", false) => Act::Undo,
        ("z", true) | ("y", _) => Act::Redo,
        ("c", false) => Act::Copy,
        ("c", true) => Act::Painter,
        ("x", false) => Act::Cut,
        ("v", _) => Act::Paste,
        ("a", _) => Act::SelectAll,
        ("d", _) => Act::Duplicate,
        ("b", _) => Act::Bold,
        ("i", _) => Act::Italic,
        ("u", _) => Act::Underline,
        ("m", _) => Act::NewSlide,
        ("g", false) => Act::Group,
        ("g", true) => Act::Ungroup,
        ("l", _) => Act::Left,
        ("e", false) => Act::Center,
        ("r", _) => Act::Right,
        ("j", _) => Act::Justify,
        ("=" | "+", _) => Act::ZoomIn,
        ("-" | "_", _) => Act::ZoomOut,
        ("0", _) => Act::FitWidth,
        (">" | ".", true) => Act::Bigger,
        ("<" | ",", true) => Act::Smaller,
        ("e", true) => Act::ExportOffice,
        (other, _) => return control_tool(other),
    };
    Some((act, ""))
}

impl App {
    pub(super) fn slide_key(&self, text: &str, control: bool, shift: bool, alt: bool) -> bool {
        if is(text, Key::F5) {
            self.act(if shift { Act::PresentHere } else { Act::Present }, "");
            return true;
        }
        let editing = self.with_deck(|deck| deck.view.is_editing()).unwrap_or_default();
        if editing && self.text_key(text, control, shift, alt) {
            return true;
        }
        if control && !alt {
            let Some((act, value)) = control_act(text, shift) else { return false };
            let value = if act == Act::Full { self.text.t(value) } else { value.to_owned() };
            self.act(act, &value);
            return true;
        }
        !editing && self.object_key(text, shift)
    }

    fn text_key(&self, text: &str, control: bool, shift: bool, alt: bool) -> bool {
        if let Some(motion) = motion(text, control, alt) {
            self.look_at_deck(|deck, fonts| deck.view.move_caret(&mut deck.document, fonts, motion, shift));
            return true;
        }
        let word = is_word_key(control, alt);
        if is(text, Key::Backspace) {
            self.change_deck(|deck, fonts| deck.view.erase(&mut deck.document, fonts, if word { Erase::WordBefore } else { Erase::Before }));
        } else if is(text, Key::Delete) {
            self.change_deck(|deck, fonts| deck.view.erase(&mut deck.document, fonts, if word { Erase::WordAfter } else { Erase::After }));
        } else if is(text, Key::Return) {
            self.type_on_slide("\n");
        } else if is(text, Key::Tab) {
            self.tab_key(false);
        } else if is(text, Key::Backtab) {
            self.tab_key(true);
        } else if is(text, Key::Escape) {
            self.end_text();
            self.touched();
        } else {
            return false;
        }
        true
    }

    fn tab_key(&self, backwards: bool) {
        if self.with_deck(|deck| deck.view.cells(&deck.document).is_some()).unwrap_or_default() {
            return self.change_deck(|deck, fonts| deck.view.next_cell(&mut deck.document, fonts, backwards).map(|_| ()));
        }
        self.act(if backwards { Act::Outdent } else { Act::Indent }, "");
    }

    fn arrow_key(&self, (across, down): (f64, f64), (picked, shift): (usize, bool)) {
        if picked == 0 {
            return self.act(if across + down < 0.0 { Act::PreviousPage } else { Act::NextPage }, "");
        }
        let step = if shift { LONG_NUDGE } else { NUDGE };
        self.change_deck(|deck, _| deck.view.nudge(&mut deck.document, across * step, down * step));
    }

    fn object_key(&self, text: &str, shift: bool) -> bool {
        let picked = self.with_deck(|deck| deck.view.selection().len()).unwrap_or_default();
        if let Some(way) = arrow(text) {
            self.arrow_key(way, (picked, shift));
            return true;
        }
        if let Some((_, act)) = PAGE_KEYS.iter().find(|(key, _)| is(text, *key)) {
            self.act(*act, "");
        } else if is(text, Key::Backspace) || is(text, Key::Delete) {
            if picked > 0 {
                self.act(Act::Delete, "");
            }
        } else if is(text, Key::Tab) || is(text, Key::Backtab) {
            self.look_at_deck(|deck, _| deck.view.select_next(&deck.document, shift || is(text, Key::Backtab)));
        } else if is(text, Key::Escape) && self.is_drawing() {
            self.take_pen(NO_TOOL);
        } else if is(text, Key::Escape) {
            self.look_at_deck(|deck, _| {
                deck.view.select(Vec::new());
                Ok(())
            });
        } else if is(text, Key::Return) || is(text, Key::F2) {
            return self.enter_text();
        } else {
            return false;
        }
        true
    }

    pub(super) fn enter_text(&self) -> bool {
        let id = self.with_deck(|deck| match deck.picked().as_slice() {
            [only] if only.holds_text() && !only.is_locked() => Some(only.id.clone()),
            _ => None,
        });
        let Some(Some(id)) = id else {
            let mut entered = false;
            self.look_at_deck(|deck, fonts| {
                entered = deck.view.begin_first_cell(&mut deck.document, fonts)?;
                Ok(())
            });
            return entered;
        };
        self.look_at_deck(|deck, fonts| {
            deck.view.begin_text(&mut deck.document, fonts, &id)?;
            deck.view.move_caret(&mut deck.document, fonts, Motion::TextEnd, false)
        });
        true
    }

    pub(super) fn type_on_slide(&self, text: &str) {
        let editing = self.with_deck(|deck| deck.view.is_editing()).unwrap_or_default();
        if editing || self.enter_text() {
            self.change_deck(|deck, fonts| deck.view.type_text(&mut deck.document, fonts, text));
        }
    }
}
