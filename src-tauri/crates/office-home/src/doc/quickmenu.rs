use super::keys::is;
use super::quickitems::{Pick, QuickItem, CHIPS, INSERTS};
use crate::app::App;
use crate::Act;
use office_doc::{folded, Trigger};
use serde_json::json;
use slint::platform::Key;
use slint::{ModelRc, SharedString, VecModel};

const INSERT: char = '/';
const MENTION: char = '@';
const RIBBON_HEIGHT: f32 = 214.0;
const DATE: &str = "%d/%m/%Y";

pub(super) struct Quick {
    sign: char,
    trigger: Trigger,
    at: usize,
    moved: bool,
    closed: bool,
}

impl Quick {
    fn items(&self) -> &'static [QuickItem] {
        if self.sign == INSERT { &INSERTS } else { &CHIPS }
    }
}

fn matching(app: &App, quick: &Quick) -> Vec<&'static QuickItem> {
    let query = folded(&quick.trigger.query);
    quick.items().iter().filter(|item| folded(&format!("{} {} {}", item.label, app.text.t(item.label), item.words)).contains(&query)).collect()
}

fn today() -> String {
    chrono::Local::now().format(DATE).to_string()
}

impl App {
    fn trigger_now(&self) -> Option<(char, Trigger)> {
        if self.docs().get_reading() {
            return None;
        }
        self.with_writing(|writing| [INSERT, MENTION].into_iter().find_map(|sign| Some((sign, writing.document.trigger(sign)?)))).flatten()
    }

    pub(super) fn open_quick(&self) {
        if self.doc_screen.quick.borrow().is_none() {
            let opened = self.trigger_now().map(|(sign, trigger)| Quick { sign, trigger, at: 0, moved: false, closed: false });
            self.doc_screen.quick.replace(opened);
        }
        self.show_quick();
    }

    pub(super) fn show_quick(&self) {
        let mut held = self.doc_screen.quick.borrow_mut();
        let Some(quick) = held.as_mut() else { return self.docs().set_quick_rows(ModelRc::default()) };
        match self.trigger_now().filter(|(sign, _)| *sign == quick.sign) {
            Some((_, trigger)) if trigger != quick.trigger => *quick = Quick { trigger, at: 0, moved: false, ..*quick },
            Some(_) => {}
            None => {
                *held = None;
                return self.docs().set_quick_rows(ModelRc::default());
            }
        }
        let shown = if quick.closed { Vec::new() } else { matching(self, quick) };
        let label = |item: &&QuickItem| -> SharedString {
            let label = self.text.t(item.label);
            if item.pick == Pick::Today { format!("{label} ({})", today()).into() } else { label.into() }
        };
        let docs = self.docs();
        docs.set_quick_title(self.text.t(if quick.sign == INSERT { "Chèn nhanh" } else { "Thẻ thông minh (@ Smart Chips)" }).into());
        docs.set_quick_at(quick.at as i32);
        docs.set_quick_rows(ModelRc::new(VecModel::from(shown.iter().map(label).collect::<Vec<_>>())));
    }

    pub(super) fn quick_key(&self, text: &str) -> bool {
        let count = slint::Model::row_count(&self.docs().get_quick_rows());
        if count == 0 {
            return false;
        }
        let (down, up) = (is(text, Key::DownArrow), is(text, Key::UpArrow));
        let pressed = {
            let mut held = self.doc_screen.quick.borrow_mut();
            let Some(quick) = held.as_mut() else { return false };
            if down || up {
                quick.at = (quick.at + if down { 1 } else { count - 1 }) % count;
                quick.moved = true;
            } else if is(text, Key::Escape) {
                quick.closed = true;
            } else if !(is(text, Key::Return) || is(text, Key::Tab)) || (quick.sign == MENTION && !quick.moved && quick.trigger.query.is_empty()) {
                return false;
            }
            quick.at
        };
        if down || up || is(text, Key::Escape) {
            self.show_quick();
        } else {
            self.pick_quick(pressed as i32);
        }
        true
    }

    pub(super) fn pick_quick(&self, row: i32) {
        let Some(quick) = self.doc_screen.quick.take() else { return };
        let picked = usize::try_from(row).ok().and_then(|row| matching(self, &quick).get(row).copied());
        let revision = self.with_writing(|writing| writing.document.revision()).unwrap_or_default();
        self.change_doc(|document| document.drop_trigger(&quick.trigger));
        if let Some(item) = picked {
            self.run_quick(item);
        }
        self.with_writing(|writing| writing.document.fuse_since(revision));
        self.show_writing();
        let editor = self.editor();
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
    }

    fn run_quick(&self, item: &QuickItem) {
        match item.pick {
            Pick::Do(act, value) => self.act(act, value),
            Pick::Open(popup) => {
                let caret = self.docs().get_caret();
                self.show_popup(popup, caret.x, caret.y + RIBBON_HEIGHT);
            }
            Pick::Date => self.act(Act::DocAdd, &format!("text|{}", today())),
            Pick::Today => self.act(Act::DocAdd, &format!("smartChip|{}", json!({ "kind": "date", "value": today() }))),
        }
    }
}
