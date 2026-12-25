use crate::app::App;
use crate::Act;
use office_doc::{Motion, Unit};
use slint::platform::Key;
use slint::SharedString;

const READING_ACTS: [Act; 7] = [Act::Copy, Act::SelectAll, Act::Find, Act::ZoomIn, Act::ZoomOut, Act::ZoomReset, Act::Print];
const ALT_KEYS: [(&str, Act, &str); 6] = [
    ("m", Act::DocReview, "comment-new"),
    ("f", Act::DocForm, "foot"),
    ("d", Act::DocForm, "end"),
    ("n", Act::DocView, "draft"),
    ("p", Act::DocView, "pages"),
    ("o", Act::DocPanel, "outline"),
];

pub(super) fn is(text: &str, key: Key) -> bool {
    text == SharedString::from(key).as_str()
}

fn unit(control: bool, alt: bool) -> Unit {
    let word = if cfg!(target_os = "macos") { alt } else { control };
    if word { Unit::Word } else { Unit::Letter }
}

fn motion(text: &str, control: bool, alt: bool) -> Option<Motion> {
    let word = unit(control, alt) == Unit::Word;
    let to_edge = cfg!(target_os = "macos") && control;
    let choose = |edge: Motion, by_word: Motion, plain: Motion| if to_edge { edge } else if word { by_word } else { plain };
    [
        (Key::LeftArrow, choose(Motion::LineStart, Motion::WordLeft, Motion::Left)),
        (Key::RightArrow, choose(Motion::LineEnd, Motion::WordRight, Motion::Right)),
        (Key::UpArrow, choose(Motion::DocumentStart, Motion::ParagraphUp, Motion::Up)),
        (Key::DownArrow, choose(Motion::DocumentEnd, Motion::ParagraphDown, Motion::Down)),
        (Key::Home, if control { Motion::DocumentStart } else { Motion::LineStart }),
        (Key::End, if control { Motion::DocumentEnd } else { Motion::LineEnd }),
        (Key::PageUp, Motion::PageUp),
        (Key::PageDown, Motion::PageDown),
    ]
    .into_iter()
    .find_map(|(key, motion)| is(text, key).then_some(motion))
}

fn shifted_act(text: &str) -> Option<(Act, &'static str)> {
    Some(match text {
        "z" => (Act::Redo, ""),
        "x" => (Act::Strike, ""),
        "v" => (Act::PasteValues, ""),
        "c" => (Act::Painter, ""),
        "7" | "&" => (Act::Numbers, ""),
        "8" | "*" => (Act::Bullets, ""),
        "9" | "(" => (Act::Checklist, ""),
        "b" => (Act::Quote, ""),
        ">" | "." => (Act::Bigger, ""),
        "<" | "," => (Act::Smaller, ""),
        "e" => (Act::DocReview, "track-toggle"),
        _ => return plain_act(text),
    })
}

fn plain_act(text: &str) -> Option<(Act, &'static str)> {
    Some(match text {
        "z" => (Act::Undo, ""),
        "y" => (Act::Redo, ""),
        "c" => (Act::Copy, ""),
        "x" => (Act::Cut, ""),
        "v" => (Act::Paste, ""),
        "a" => (Act::SelectAll, ""),
        "b" => (Act::Bold, ""),
        "i" => (Act::Italic, ""),
        "u" => (Act::Underline, ""),
        "l" => (Act::Left, ""),
        "e" => (Act::Center, ""),
        "r" => (Act::Right, ""),
        "j" => (Act::Justify, ""),
        "k" => (Act::Link, ""),
        "f" | "h" => (Act::Find, ""),
        "g" => (Act::GoToPage, ""),
        "]" => (Act::Bigger, ""),
        "[" => (Act::Smaller, ""),
        "." => (Act::Superscript, ""),
        "," => (Act::Subscript, ""),
        "\\" => (Act::ClearFormat, ""),
        "=" | "+" => (Act::ZoomIn, ""),
        "-" | "_" => (Act::ZoomOut, ""),
        "0" => (Act::ZoomReset, ""),
        "p" => (Act::Print, ""),
        "/" => (Act::DocText, "shortcuts"),
        _ => return None,
    })
}

fn style_key(text: &str) -> Option<&'static str> {
    let level = text.parse::<usize>().ok()?;
    ["normal", "h1", "h2", "h3", "h4", "h5", "h6"].get(level).copied()
}

impl App {
    fn reading_key(&self, text: &str, control: bool) {
        if is(text, Key::Escape) {
            return self.act(Act::DocReading, "");
        }
        let allowed = plain_act(&text.to_lowercase()).filter(|(act, _)| control && READING_ACTS.contains(act));
        if let Some((act, value)) = allowed {
            self.act(act, value);
        }
    }

    pub(super) fn doc_key(&self, text: &str, control: bool, shift: bool, alt: bool) -> bool {
        if self.quick_key(text) {
            return true;
        }
        if let Some(motion) = motion(text, control, alt) {
            self.look_at_doc(|writing, fonts| {
                writing.view.move_caret(&mut writing.document, fonts, motion, shift);
                writing.view.reveal(&writing.document, fonts);
            });
            return true;
        }
        if self.docs().get_reading() {
            self.reading_key(text, control);
            return true;
        }
        if self.doc_edit_key(text, control, shift, alt) {
            return true;
        }
        if is(text, Key::F7) && shift {
            self.act(Act::DocForm, "synonyms");
            return true;
        }
        if shift && is(text, Key::F3) {
            self.act(Act::DocText, "case=turn");
            return true;
        }
        if !control {
            return false;
        }
        let lower = text.to_lowercase();
        if alt {
            return self.alt_key(&lower);
        }
        let Some((act, value)) = (if shift { shifted_act(&lower) } else { plain_act(&lower) }) else { return false };
        self.act(act, value);
        true
    }

    fn alt_key(&self, letter: &str) -> bool {
        let style = || style_key(letter).map(|style| (Act::BlockStyle, style));
        let Some((act, value)) = ALT_KEYS.iter().find(|key| key.0 == letter).map(|key| (key.1, key.2)).or_else(style) else { return false };
        self.act(act, value);
        true
    }

    fn doc_edit_key(&self, text: &str, control: bool, shift: bool, alt: bool) -> bool {
        let unit = unit(control, alt);
        if is(text, Key::Backspace) {
            self.change_doc(|document| document.backspace(unit));
        } else if is(text, Key::Delete) {
            self.change_doc(|document| document.delete_forward(unit));
        } else if is(text, Key::Return) {
            self.change_doc(|document| match (control, shift) {
                (true, _) => document.insert_page_break(),
                (false, true) => document.line_break(),
                (false, false) => document.enter(),
            });
        } else if is(text, Key::Backtab) || (is(text, Key::Tab) && shift) {
            self.change_doc(office_doc::Document::back_tab);
        } else if is(text, Key::Tab) && !control {
            self.change_doc(office_doc::Document::tab);
        } else if is(text, Key::Escape) {
            self.leave_modes();
        } else {
            return false;
        }
        true
    }

    fn leave_modes(&self) {
        if self.doc_screen.inking.is_on() {
            self.stop_inking();
        } else if self.is_brushing() {
            self.pick_brush();
        } else if self.docs().get_finding() {
            self.close_find();
        }
    }

    pub(super) fn type_in_doc(&self, text: &str) {
        let rules = self.doc_screen.rules.borrow().clone();
        self.change_doc(|document| {
            if text.contains(['\n', '\r']) {
                return document.paste_text(text);
            }
            document.type_text(text);
            document.autocorrect(&rules);
        });
        self.open_quick();
    }
}
