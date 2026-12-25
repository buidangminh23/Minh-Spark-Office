use super::history;
use crate::actions::MAX_REQUESTS;
use crate::app::App;
use crate::messages::ACTION_FAILED;
use crate::{Ask, Dialog};
use office_core::{now_ms, Core, FileMeta, MetaPatch, Result, Scope, WebChore};
use slint::TimerMode;
use std::time::Duration;

const STORE_DELAY: Duration = Duration::from_millis(1500);
pub(super) const SAVE_FAILED: &str = "Chưa lưu được tài liệu. Nội dung đang soạn vẫn được giữ nguyên, hãy thử lại.";
const OTHER_COPY: &str = "Bản do cửa sổ khác lưu, trước khi bị thay";
const BEFORE_RECOVERY: &str = "Bản trước khi mở lại thay đổi chưa lưu";

pub(super) type Then = Box<dyn FnOnce(&App, bool)>;

pub(super) enum Goal {
    Drop(String),
    Quit,
    Launch(Vec<String>),
}

struct Draft {
    meta: FileMeta,
    scope: Scope,
    bytes: Vec<u8>,
    recovered: bool,
}

fn write(core: &Core, draft: Draft) -> Result<FileMeta> {
    let Draft { meta, scope, bytes, recovered } = draft;
    let stored = core.list_files(&scope)?.into_iter().find(|file| file.id == meta.id);
    let newer = stored.as_ref().is_some_and(|stored| stored.updated_at > meta.updated_at);
    if newer || recovered {
        if let Some(other) = core.load_content(&scope, &meta.id)?.filter(|other| *other != bytes) {
            core.save_version(&scope, &meta.id, &other, Some(if recovered { BEFORE_RECOVERY } else { OTHER_COPY }))?;
        }
    }
    let saved = FileMeta { updated_at: now_ms(), size: bytes.len() as f64, ..stored.unwrap_or(meta) };
    core.save_file(&scope, saved.clone(), Some(&bytes))?;
    if let Err(error) = history::keep_regularly(core, &scope, (&saved, &bytes)) {
        eprintln!("history: {}", error.code());
    }
    Ok(saved)
}

impl App {
    pub(crate) fn store_soon(&self) {
        if !self.desk.storing.running() {
            self.desk.storing.start(TimerMode::SingleShot, STORE_DELAY, || Self::with_current(Self::store));
        }
    }

    fn changed_ids(&self) -> Vec<String> {
        self.desk.tabs.borrow().iter().filter(|tab| tab.paper.is_changed()).map(|tab| tab.meta.id.clone()).collect()
    }

    pub(crate) fn has_unsaved(&self) -> bool {
        self.is_typing() || !self.changed_ids().is_empty()
    }

    fn store(&self) {
        for id in self.changed_ids() {
            if self.desk.auto_save.get() {
                let kept = id.clone();
                self.save(
                    &id,
                    Box::new(move |app, saved| {
                        if !saved {
                            app.keep_copy(&kept);
                            app.fail(SAVE_FAILED);
                        }
                    }),
                );
            } else {
                self.keep_copy(&id);
            }
        }
    }

    pub(super) fn save_now(&self) {
        self.commit_entry();
        let id = self.desk.current.borrow().clone();
        let Some(saved_text) = self.with_tab(|tab| tab.paper.facts().saved) else { return };
        self.save(&id, Box::new(move |app, saved| if saved { app.tell(&app.text.t(saved_text)) } else { app.fail(SAVE_FAILED) }));
    }

    pub(super) fn save(&self, id: &str, then: Then) {
        let ready = self.with_tab_of(id, |tab| {
            tab.after.push(then);
            !tab.saving
        });
        if ready == Some(true) {
            self.start_save(id);
        }
    }

    fn start_save(&self, id: &str) {
        let draft = self.with_tab_of(id, |tab| {
            let bytes = tab.paper.bytes()?;
            tab.saving = true;
            tab.running = std::mem::take(&mut tab.after);
            Ok::<_, String>((Draft { meta: tab.meta.clone(), scope: tab.scope.clone(), bytes, recovered: tab.recovered }, tab.paper.revision()))
        });
        let (draft, revision) = match draft {
            Some(Ok(draft)) => draft,
            Some(Err(error)) => {
                eprintln!("desk: {error}");
                let waiting = self.with_tab_of(id, |tab| std::mem::take(&mut tab.after)).unwrap_or_default();
                return waiting.into_iter().for_each(|then| then(self, false));
            }
            None => return,
        };
        self.show_state();
        let id = id.to_owned();
        self.in_background(move |core| write(core, draft), move |app, outcome| app.finish_save(&id, revision, outcome));
    }

    fn finish_save(&self, id: &str, revision: u64, outcome: Result<FileMeta>) {
        let saved = outcome.is_ok();
        let state = self.with_tab_of(id, |tab| {
            tab.saving = false;
            match outcome {
                Ok(meta) => {
                    let name = std::mem::replace(&mut tab.meta, meta).name;
                    if tab.renamed {
                        tab.meta.name = name;
                    }
                    tab.recovered = false;
                    tab.paper.mark_saved(revision);
                }
                Err(error) => eprintln!("desk: {}", error.code()),
            }
            (std::mem::take(&mut tab.running), !tab.after.is_empty(), tab.paper.is_changed(), std::mem::take(&mut tab.renamed))
        });
        let Some((running, again, changed, renamed)) = state else { return };
        if renamed {
            self.store_name(id);
        }
        if saved && !changed {
            self.forget_copy(id);
        }
        self.show_documents();
        self.show_state();
        self.reload();
        running.into_iter().for_each(|then| then(self, saved));
        if again {
            self.start_save(id);
        }
    }

    pub(super) fn reach(&self, goal: Goal) {
        self.reach_without(goal, Vec::new());
    }

    pub(super) fn reach_without(&self, goal: Goal, given_up: Vec<String>) {
        self.commit_entry();
        let mut changed = self.changed_ids().into_iter().filter(|id| !given_up.contains(id));
        let waiting = match &goal {
            Goal::Drop(id) => changed.find(|changed| changed == id),
            Goal::Quit | Goal::Launch(_) => changed.next(),
        };
        match waiting {
            None => self.finish(goal, given_up),
            Some(id) if self.desk.auto_save.get() => self.save_then(&id, goal, given_up),
            Some(id) => self.ask_to_leave(&id, goal, given_up),
        }
    }

    pub(super) fn save_then(&self, id: &str, goal: Goal, given_up: Vec<String>) {
        let unsaved = id.to_owned();
        self.save(
            id,
            Box::new(move |app, saved| {
                if saved {
                    return app.reach_without(goal, given_up);
                }
                app.keep_copy(&unsaved);
                app.ask_to_leave(&unsaved, goal, given_up);
                app.editor().set_ask_error(app.text.t(SAVE_FAILED).into());
            }),
        );
    }

    fn give_up(&self, ids: &[String]) {
        for id in ids {
            self.forget_copy(id);
            self.with_tab_of(id, |tab| tab.paper.mark_saved(tab.paper.revision()));
        }
    }

    pub(crate) fn forget_given_up(&self) {
        for id in self.desk.given_up.take() {
            self.forget_copy(&id);
        }
    }

    pub(crate) fn keep_after_all(&self) {
        self.desk.leaving.set(false);
        self.desk.given_up.take();
    }

    fn finish(&self, goal: Goal, given_up: Vec<String>) {
        match goal {
            Goal::Drop(id) => {
                self.give_up(&given_up);
                self.drop_document(&id);
            }
            Goal::Quit => {
                self.give_up(&given_up);
                if slint::quit_event_loop().is_err() {
                    eprintln!("desk: the event loop had already ended");
                }
            }
            Goal::Launch(requests) => {
                self.shell().set_dialog(Dialog::Opening);
                self.desk.leaving.set(true);
                self.desk.given_up.replace(given_up);
                if (self.launch)(requests).is_err() {
                    self.opening_failed();
                }
            }
        }
    }

    pub(crate) fn hand_over(&self, requests: Vec<String>) {
        let here = self.core.active_scope();
        let kept: Vec<String> = self.desk.tabs.borrow().iter().filter(|tab| tab.scope == here).map(|tab| tab.meta.id.clone()).collect();
        let room = MAX_REQUESTS.saturating_sub(requests.len());
        let open: Vec<String> = kept.into_iter().rev().take(room).rev().map(|id| format!("{}{id}", super::OPEN_PREFIX)).filter(|open| !requests.contains(open)).collect();
        self.reach(Goal::Launch(open.into_iter().chain(requests).collect()));
    }

    pub(crate) fn may_close(&self) -> bool {
        if !self.editor().get_busy().is_empty() {
            self.tell(&self.text.t("Office 23 đang xử lý tệp. Hãy chờ xong rồi đóng lại."));
            return false;
        }
        if self.desk.leaving.get() || !self.has_unsaved() {
            return true;
        }
        if self.editor().get_ask() == Ask::None {
            self.reach(Goal::Quit);
        }
        false
    }

    pub(crate) fn commit_title(&self) {
        let editor = self.editor();
        let name = editor.get_typed_title();
        if !name.is_empty() {
            editor.set_typed_title("".into());
            self.rename_document(&name);
        }
    }

    pub(crate) fn rename_document(&self, name: &str) {
        let name = name.trim().to_owned();
        let changed = self.with_tab(|tab| {
            if name.is_empty() || name == tab.meta.name {
                return None;
            }
            tab.meta.name = name;
            tab.renamed = tab.saving;
            Some(tab.meta.id.clone())
        });
        self.show_paper();
        if let Some(Some(id)) = changed {
            self.store_name(&id);
        }
    }

    fn store_name(&self, id: &str) {
        let Some((scope, name)) = self.with_tab_of(id, |tab| (tab.scope.clone(), tab.meta.name.clone())) else { return };
        let id = id.to_owned();
        self.in_background(
            move |core| core.update_meta(&scope, &id, MetaPatch { name: Some(name), ..MetaPatch::default() }),
            |app, outcome| {
                match outcome {
                    Ok(Some(meta)) => {
                        app.with_tab_of(&meta.id.clone(), |tab| if !tab.renamed { tab.meta = meta });
                    }
                    Ok(None) => {}
                    Err(_) => app.fail(ACTION_FAILED),
                }
                app.reload();
            },
        );
    }

    pub(super) fn toggle_auto_save(&self) {
        let on = !self.desk.auto_save.get();
        self.desk.auto_save.set(on);
        (self.desk.auto_save_changed.borrow())(on);
        self.in_background(
            move |core| core.push_web_chore(&WebChore::AutoSave { on }),
            |_, outcome| {
                if let Err(error) = outcome {
                    eprintln!("desk: {}", error.code());
                }
            },
        );
        self.show_state();
        if on {
            self.store_soon();
        }
    }

    pub(crate) fn follow_library(&self) {
        let newer: Vec<String> = {
            let library = self.library.borrow();
            let mut tabs = self.desk.tabs.borrow_mut();
            let follow = |tab: &mut super::Tab| {
                let stored = library.by_id(&tab.meta.id)?;
                let newer = stored.updated_at > tab.meta.updated_at;
                tab.meta.name.clone_from(&stored.name);
                (newer && !tab.saving && !tab.paper.is_changed()).then(|| tab.meta.id.clone())
            };
            if *self.scope.borrow() == self.core.active_scope() { tabs.iter_mut().filter_map(follow).collect() } else { Vec::new() }
        };
        for id in newer {
            self.load_newer(&id);
        }
        self.show_documents();
    }

    fn load_newer(&self, id: &str) {
        let Some((scope, revision)) = self.with_tab_of(id, |tab| (tab.scope.clone(), tab.paper.revision())) else { return };
        let Some(meta) = self.library.borrow().by_id(id).cloned() else { return };
        let wanted = id.to_owned();
        let kind = meta.kind;
        self.in_background(move |core| super::load(core, &scope, &wanted, kind), move |app, loaded| {
            let super::Loaded::Native(paper) = loaded else { return };
            if app.is_typing() {
                return;
            }
            let outcome = app.with_tab_of(&meta.id, |tab| {
                if tab.paper.is_changed() || tab.paper.revision() != revision {
                    return Ok(());
                }
                tab.meta = meta.clone();
                tab.paper.swap(paper)
            });
            app.grid.clip.take();
            if let Some(Err(error)) = outcome {
                eprintln!("desk: {error}");
            }
            app.show_paper();
        });
    }
}
