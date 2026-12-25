use super::save::Goal;
use super::{Paper, Recovery, EDIT_FAILED};
use crate::app::App;
use crate::{Ask, FormField};
use slint::{Model, ModelRc, SharedString, VecModel};
use std::path::{Path, PathBuf};

const CHOICES_WIDTH: f32 = 402.0;
const CHOICE_EXTRA: f32 = 30.0;
const LETTER_WIDTH: f32 = 7.0;

pub(crate) type Deed = Box<dyn FnOnce(&App)>;
type Submit = Box<dyn Fn(&App, &[FormField]) -> Result<Deed, String>>;

pub(crate) struct Form {
    pub title: String,
    pub text: String,
    pub agree: &'static str,
    pub fields: Vec<FormField>,
    pub submit: Submit,
}

pub(super) enum Pending {
    Leave { id: String, goal: Goal, given_up: Vec<String> },
    Recover { id: String, paper: Paper, path: PathBuf },
    Web,
    Form(Submit),
}

pub(crate) fn text_field(label: &str, value: &str) -> FormField {
    FormField { label: label.into(), value: value.into(), ..FormField::default() }
}

pub(crate) fn choice_field(label: &str, choices: Vec<SharedString>) -> FormField {
    FormField { label: label.into(), choices: ModelRc::new(VecModel::from(choices)), ..FormField::default() }
}

fn is_too_wide(choices: &ModelRc<SharedString>) -> bool {
    choices.iter().map(|choice| choice.chars().count() as f32 * LETTER_WIDTH + CHOICE_EXTRA).sum::<f32>() > CHOICES_WIDTH
}

fn agree_label(kind: Ask) -> &'static str {
    match kind {
        Ask::Leave => "Lưu",
        Ask::Recover => "Mở thay đổi chưa lưu",
        _ => "Mở bản đầy đủ",
    }
}

impl App {
    pub(super) fn question(&self, kind: Ask, pending: Pending, title: &str, text: &str) {
        self.desk.fields.set_vec(Vec::new());
        self.put(kind, pending, (title, text, agree_label(kind)));
    }

    fn put(&self, kind: Ask, pending: Pending, (title, text, agree): (&str, &str, &str)) {
        let editor = self.editor();
        self.desk.pending.replace(Some(pending));
        editor.set_ask_title(self.text.t(title).into());
        editor.set_ask_text(self.text.t(text).into());
        editor.set_ask_agree(self.text.t(agree).into());
        editor.set_ask_error("".into());
        editor.set_ask(kind);
    }

    pub(crate) fn ask_form(&self, form: Form) {
        self.commit_entry();
        let translated = |field: FormField| FormField { label: self.text.t(&field.label).into(), stacked: is_too_wide(&field.choices), ..field };
        self.desk.fields.set_vec(form.fields.into_iter().map(translated).collect::<Vec<_>>());
        self.put(Ask::Form, Pending::Form(form.submit), (&form.title, &form.text, form.agree));
    }

    pub(super) fn ask_to_leave(&self, id: &str, goal: Goal, given_up: Vec<String>) {
        if *self.desk.current.borrow() != id || !self.editor().get_open() {
            self.pick_document(id);
        }
        let name = self.with_tab_of(id, |tab| tab.meta.name.clone()).unwrap_or_default();
        let title = self.text.fill("Lưu thay đổi trong “{0}”?", &[&name]);
        self.question(Ask::Leave, Pending::Leave { id: id.to_owned(), goal, given_up }, &title, "Nếu không lưu, những thay đổi từ lần lưu trước sẽ mất.");
    }

    pub(crate) fn offer_web(&self, feature: &str) {
        self.commit_entry();
        let title = if feature.is_empty() { self.text.t("Tính năng này cần trình soạn thảo đầy đủ") } else { self.text.fill("“{0}” cần trình soạn thảo đầy đủ", &[feature]) };
        self.question(Ask::Web, Pending::Web, &title, "Office 23 sẽ lưu tài liệu rồi mở lại trong trình soạn thảo đầy đủ để bạn dùng tính năng này.");
    }

    fn close_ask(&self) -> Option<Pending> {
        let editor = self.editor();
        editor.set_ask(Ask::None);
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
        self.desk.pending.take()
    }

    pub(super) fn cancel_ask(&self) {
        self.close_ask();
    }

    pub(super) fn answer(&self, agreed: bool) {
        let pending = self.desk.pending.take();
        if let (Some(Pending::Form(submit)), true) = (&pending, agreed) {
            let fields: Vec<FormField> = self.desk.fields.iter().collect();
            match submit(self, &fields) {
                Ok(deed) => {
                    self.close_ask();
                    deed(self);
                }
                Err(problem) => {
                    self.desk.pending.replace(pending);
                    self.editor().set_ask_error(problem.into());
                }
            }
            return;
        }
        self.close_ask();
        match (pending, agreed) {
            (Some(Pending::Leave { id, goal, given_up }), true) => self.save_then(&id, goal, given_up),
            (Some(Pending::Leave { id, goal, mut given_up }), false) => {
                given_up.push(id);
                self.reach_without(goal, given_up);
            }
            (Some(Pending::Recover { id, paper, path }), true) => self.recover(&id, paper, &path),
            (Some(Pending::Recover { path, .. }), false) => Recovery::forget(&path),
            (Some(Pending::Web), true) => self.open_in_web(),
            _ => {}
        }
    }

    fn recover(&self, id: &str, mut paper: Paper, path: &Path) {
        paper.mark_unsaved();
        self.grid.clip.take();
        let swapped = self.with_tab_of(id, |tab| {
            tab.recovered = true;
            tab.paper.swap(paper)
        });
        if let Some(Err(error)) = swapped {
            eprintln!("recovery: {error}");
            return self.fail(EDIT_FAILED);
        }
        if self.keep_copy(id) {
            Recovery::forget(path);
        }
        self.touched();
    }

    fn open_in_web(&self) {
        self.bring_here(Self::open_here_in_web);
    }

    fn open_here_in_web(&self) {
        let id = self.desk.current.borrow().clone();
        let requests = vec![format!("{}{id}", super::OPEN_PREFIX)];
        if self.with_tab(|tab| tab.paper.is_changed()) == Some(true) {
            self.save(&id, Box::new(move |app, saved| if saved { app.hand_over(requests) } else { app.fail(super::save::SAVE_FAILED) }));
        } else {
            self.hand_over(requests);
        }
    }
}
