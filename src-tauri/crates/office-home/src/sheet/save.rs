use crate::app::App;
use crate::messages::ACTION_FAILED;
use crate::{Ask, Dialog};
use office_core::{now_ms, Core, FileMeta, MetaPatch, Result, Scope, WebChore};
use office_sheet::Area;
use slint::winit_030::WinitWindowAccessor;
use slint::{ComponentHandle, TimerMode};
use std::time::Duration;

const STORE_DELAY: Duration = Duration::from_millis(1500);
const SAVE_FAILED: &str = "Chưa lưu được tài liệu. Nội dung đang soạn vẫn được giữ nguyên, hãy thử lại.";
const OTHER_COPY: &str = "Bản lưu từ nơi khác trước khi ghi đè";
const BYTE_ORDER_MARK: &str = "\u{feff}";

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
}

fn write(core: &Core, draft: Draft) -> Result<FileMeta> {
    let Draft { meta, scope, bytes } = draft;
    let stored = core.list_files(&scope)?.into_iter().find(|file| file.id == meta.id);
    if stored.as_ref().is_some_and(|stored| stored.updated_at > meta.updated_at) {
        if let Some(other) = core.load_content(&scope, &meta.id)?.filter(|other| *other != bytes) {
            core.save_version(&scope, &meta.id, &other, Some(OTHER_COPY))?;
        }
    }
    let saved = FileMeta { updated_at: now_ms(), size: bytes.len() as f64, ..stored.unwrap_or(meta) };
    core.save_file(&scope, saved.clone(), Some(&bytes))?;
    Ok(saved)
}

fn csv_field(text: &str) -> String {
    if text.contains([',', '"', '\n', '\r']) { format!("\"{}\"", text.replace('"', "\"\"")) } else { text.to_owned() }
}

impl App {
    pub(crate) fn store_soon(&self) {
        if !self.desk.storing.running() {
            self.desk.storing.start(TimerMode::SingleShot, STORE_DELAY, || Self::with_current(Self::store));
        }
    }

    fn changed_ids(&self) -> Vec<String> {
        self.desk.books.borrow().iter().filter(|book| book.document.is_changed()).map(|book| book.meta.id.clone()).collect()
    }

    pub(crate) fn has_unsaved_sheets(&self) -> bool {
        self.is_typing() || !self.changed_ids().is_empty()
    }

    fn store(&self) {
        for id in self.changed_ids() {
            if self.desk.auto_save.get() {
                self.save(&id, Box::new(|app, saved| if !saved { app.fail(SAVE_FAILED) }));
            } else {
                self.keep_copy(&id);
            }
        }
    }

    pub(super) fn save_now(&self) {
        self.commit_entry();
        let id = self.desk.current.borrow().clone();
        self.save(&id, Box::new(|app, saved| if saved { app.tell(&app.text.t("Đã lưu bảng tính")) } else { app.fail(SAVE_FAILED) }));
    }

    pub(super) fn save(&self, id: &str, then: Then) {
        let ready = self.with_book_of(id, |book| {
            book.after.push(then);
            !book.saving
        });
        if ready == Some(true) {
            self.start_save(id);
        }
    }

    fn start_save(&self, id: &str) {
        let draft = self.with_book_of(id, |book| {
            let bytes = book.document.bytes()?;
            book.saving = true;
            book.running = std::mem::take(&mut book.after);
            Ok::<_, office_sheet::SheetError>((Draft { meta: book.meta.clone(), scope: book.scope.clone(), bytes }, book.document.revision()))
        });
        let (draft, revision) = match draft {
            Some(Ok(draft)) => draft,
            Some(Err(error)) => {
                eprintln!("sheet: {error}");
                let waiting = self.with_book_of(id, |book| std::mem::take(&mut book.after)).unwrap_or_default();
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
        let state = self.with_book_of(id, |book| {
            book.saving = false;
            match outcome {
                Ok(meta) => {
                    book.meta = meta;
                    book.document.mark_saved(revision);
                }
                Err(error) => eprintln!("sheet: {}", error.code()),
            }
            (std::mem::take(&mut book.running), !book.after.is_empty(), book.document.is_changed())
        });
        let Some((running, again, changed)) = state else { return };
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
        self.commit_entry();
        let changed = self.changed_ids();
        let waiting = match &goal {
            Goal::Drop(id) => changed.into_iter().find(|changed| changed == id),
            Goal::Quit | Goal::Launch(_) => changed.into_iter().next(),
        };
        match waiting {
            None => self.finish(goal),
            Some(id) if self.desk.auto_save.get() => self.save_then(&id, goal),
            Some(id) => self.ask_to_leave(&id, goal),
        }
    }

    pub(super) fn save_then(&self, id: &str, goal: Goal) {
        self.save(id, Box::new(move |app, saved| if saved { app.reach(goal) } else { app.fail(SAVE_FAILED) }));
    }

    pub(super) fn discard_then(&self, id: &str, goal: Goal) {
        self.forget_copy(id);
        self.with_book_of(id, |book| book.document.mark_saved(book.document.revision()));
        self.reach(goal);
    }

    fn finish(&self, goal: Goal) {
        match goal {
            Goal::Drop(id) => self.drop_document(&id),
            Goal::Quit => {
                if slint::quit_event_loop().is_err() {
                    eprintln!("sheet: the event loop had already ended");
                }
            }
            Goal::Launch(requests) => {
                self.shell().set_dialog(Dialog::Opening);
                if (self.launch)(requests).is_err() {
                    self.opening_failed();
                }
            }
        }
    }

    pub(crate) fn hand_over(&self, requests: Vec<String>) {
        let open: Vec<String> = self.desk.books.borrow().iter().map(|book| format!("{}{}", super::OPEN_PREFIX, book.meta.id)).filter(|open| !requests.contains(open)).collect();
        self.reach(Goal::Launch(open.into_iter().chain(requests).collect()));
    }

    pub(crate) fn may_close(&self) -> bool {
        if self.shell().get_dialog() == Dialog::Opening || !self.has_unsaved_sheets() {
            return true;
        }
        if self.sheets().get_ask() == Ask::None {
            self.reach(Goal::Quit);
        }
        false
    }

    pub(super) fn rename_document(&self, name: &str) {
        let name = name.trim().to_owned();
        let changed = self.with_book(|book| {
            if name.is_empty() || name == book.meta.name {
                return None;
            }
            book.meta.name.clone_from(&name);
            Some((book.scope.clone(), book.meta.id.clone()))
        });
        self.show_book();
        let Some(Some((scope, id))) = changed else { return };
        self.in_background(
            move |core| core.update_meta(&scope, &id, MetaPatch { name: Some(name), ..MetaPatch::default() }),
            |app, outcome| {
                match outcome {
                    Ok(Some(meta)) => {
                        app.with_book_of(&meta.id.clone(), |book| book.meta = meta);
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
                    eprintln!("sheet: {}", error.code());
                }
            },
        );
        self.show_state();
        if on {
            self.store_soon();
        }
    }

    pub(crate) fn follow_library(&self) {
        let changed: Vec<(String, bool)> = {
            let library = self.library.borrow();
            let mut books = self.desk.books.borrow_mut();
            let follow = |book: &mut super::Book| {
                let stored = library.by_id(&book.meta.id)?;
                let newer = stored.updated_at > book.meta.updated_at;
                book.meta.name.clone_from(&stored.name);
                (newer && !book.saving && !book.document.is_changed()).then(|| (book.meta.id.clone(), true))
            };
            if *self.scope.borrow() == self.core.active_scope() { books.iter_mut().filter_map(follow).collect() } else { Vec::new() }
        };
        for (id, _) in changed {
            self.load_newer(&id);
        }
        self.show_documents();
    }

    fn load_newer(&self, id: &str) {
        let Some(scope) = self.with_book_of(id, |book| book.scope.clone()) else { return };
        let Some(meta) = self.library.borrow().by_id(id).cloned() else { return };
        let wanted = id.to_owned();
        self.in_background(move |core| super::load(core, &scope, &wanted), move |app, loaded| {
            let super::Loaded::Native(document) = loaded else { return };
            if app.is_typing() {
                return;
            }
            let outcome = app.with_book_of(&meta.id, |book| {
                if book.document.is_changed() {
                    return Ok(());
                }
                book.meta = meta.clone();
                book.swap(*document)
            });
            if let Some(Err(error)) = outcome {
                eprintln!("sheet: {error}");
            }
            app.show_book();
        });
    }

    fn csv(&self) -> Option<(String, String)> {
        self.with_book(|book| {
            let sheet = book.document.sheet(&book.view.sheet).ok()?;
            let used = sheet.used().unwrap_or(Area::cell(0, 0));
            let line = |row: u32| (0..=used.right).map(|column| csv_field(&book.document.shown_at(&sheet.id, row, column).text)).collect::<Vec<_>>().join(",");
            let text = (0..=used.bottom).map(line).collect::<Vec<_>>().join("\r\n");
            let stem = book.meta.name.rsplit_once('.').map_or(&*book.meta.name, |(stem, _)| stem);
            Some((format!("{stem}.csv"), format!("{BYTE_ORDER_MARK}{text}\r\n")))
        })?
    }

    pub(super) fn export_csv(&self) {
        self.commit_entry();
        let Some((name, text)) = self.csv() else { return };
        let picker = || rfd::AsyncFileDialog::new().add_filter("CSV", &["csv"]).set_file_name(&name);
        let picker = self.home.window().with_winit_window(|window| picker().set_parent(window)).unwrap_or_else(picker);
        let started = slint::spawn_local(async move {
            let Some(file) = picker.save_file().await else { return };
            let written = std::fs::write(file.path(), text);
            Self::with_current(|app| match written {
                Ok(()) => app.tell(&app.text.fill("Đã xuất tệp {0}", &[&file.file_name()])),
                Err(_) => app.fail("Chưa ghi được tệp. Hãy chọn thư mục khác rồi thử lại."),
            });
        });
        if started.is_err() {
            self.fail(ACTION_FAILED);
        }
    }
}
