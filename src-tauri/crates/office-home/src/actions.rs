use crate::app::App;
use crate::drafts;
use crate::messages::{ACTION_FAILED, SIGN_OUT_FAILED};
use crate::{Dialog, DraftRow, Shell};
use office_core::{now_ms, Core, FileMeta, MetaPatch, Result, Scope, WebChore};
use slint::winit_030::winit::event::WindowEvent;
use slint::winit_030::{EventResult, WinitWindowAccessor};
use slint::{ComponentHandle, Model, Timer};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

pub const MAX_REQUESTS: usize = 64;

const DROP_BATCH: Duration = Duration::from_millis(50);
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "avif", "tif", "tiff"];
const DOCUMENT_EXTENSIONS: &[&str] = &["docx", "xlsx", "xlsm", "csv", "pptx", "pdf", "txt", "md", "html"];

impl App {
    fn file(&self, row: i32) -> Option<FileMeta> {
        self.library.borrow().at(row).cloned()
    }

    fn target(&self) -> Option<FileMeta> {
        let id = self.target.borrow().clone()?;
        self.library.borrow().by_id(&id).cloned()
    }

    fn change(&self, job: impl FnOnce(&Core, &Scope) -> Result<()> + Send + 'static, message: String) {
        let scope = self.scope.borrow().clone();
        self.in_background(
            move |core| job(core, &scope),
            move |app, outcome| {
                match outcome {
                    Ok(()) => app.tell(&message),
                    Err(_) => app.fail(ACTION_FAILED),
                }
                app.reload();
            },
        );
    }

    fn patch(&self, row: i32, patch: impl FnOnce(&FileMeta) -> (MetaPatch, &'static str)) {
        if let Some(file) = self.file(row) {
            let (patch, message) = patch(&file);
            self.change(move |core, scope| core.update_meta(scope, &file.id, patch).map(drop), self.text.t(message));
        }
    }

    fn toggle_star(&self, row: i32) {
        self.patch(row, |file| {
            let message = if file.starred { "Đã bỏ gắn sao" } else { "Đã gắn sao" };
            (MetaPatch { starred: Some(!file.starred), ..MetaPatch::default() }, message)
        });
    }

    fn trash(&self, row: i32) {
        let Some(file) = self.file(row) else { return };
        self.put_away(&file.id.clone(), move |app| {
            let patch = MetaPatch { deleted_at: Some(Some(now_ms())), ..MetaPatch::default() };
            app.change(move |core, scope| core.update_meta(scope, &file.id, patch).map(drop), app.text.t("Đã chuyển tệp vào thùng rác"));
        });
    }

    fn restore(&self, row: i32) {
        self.patch(row, |_| (MetaPatch { deleted_at: Some(None), ..MetaPatch::default() }, "Đã khôi phục tệp"));
    }

    fn duplicate(&self, row: i32) {
        let Some(file) = self.file(row) else { return };
        let name = self.text.fill("Bản sao của {0}", &[&file.name]);
        let message = self.text.fill("Đã nhân bản \"{0}\"", &[&file.name]);
        let copy = move |core: &Core, scope: &Scope| {
            let id = drafts::new_file_id(&file);
            match core.duplicate_file(scope, &file.id, &id, &name)? {
                Some(_) => core.push_web_chore(&WebChore::CopySource { from: file.id, to: id }),
                None => Err(office_core::CoreError::new("store/missing-file", "duplicate")),
            }
        };
        self.change(copy, message);
    }

    fn ask(&self, row: i32, dialog: Dialog) {
        let Some(file) = self.file(row) else { return };
        let shell = self.shell();
        shell.set_new_name(file.name.as_str().into());
        shell.set_target_name(self.text.fill("Bạn có chắc chắn muốn xoá vĩnh viễn \"{0}\"? Hành động này không thể hoàn tác.", &[&file.name]).into());
        self.target.replace(Some(file.id));
        shell.set_dialog(dialog);
    }

    fn rename(&self) {
        let name = self.shell().get_new_name().trim().to_owned();
        let Some(file) = self.target() else {
            return self.shell().set_dialog(Dialog::None);
        };
        if name.is_empty() {
            return;
        }
        self.shell().set_dialog(Dialog::None);
        if name != file.name {
            let patch = MetaPatch { name: Some(name), ..MetaPatch::default() };
            self.change(move |core, scope| core.update_meta(scope, &file.id, patch).map(drop), self.text.t("Đã đổi tên tệp"));
        }
    }

    fn remove(&self) {
        self.shell().set_dialog(Dialog::None);
        let Some(file) = self.target() else { return };
        let open = file.id.clone();
        let remove = move |core: &Core, scope: &Scope| {
            core.remove_file(scope, &file.id)?;
            core.push_web_chore(&WebChore::RemoveSource { id: file.id })
        };
        self.put_away(&open, move |app| app.change(remove, app.text.t("Đã xoá tệp vĩnh viễn")));
    }

    pub fn request(&self, requests: Vec<String>) {
        if requests.is_empty() || self.is_working() {
            return;
        }
        let mut requests = requests;
        if requests.len() > MAX_REQUESTS {
            requests.truncate(MAX_REQUESTS);
            self.fail(&self.text.fill("Mỗi lần chỉ mở được {0} tệp. Các tệp còn lại chưa được mở.", &[&MAX_REQUESTS.to_string()]));
        }
        if !self.takes(&requests) {
            self.hand_over(requests);
        }
    }

    pub fn opening_failed(&self) {
        self.keep_after_all();
        self.shell().set_dialog(Dialog::None);
        self.fail("Không mở được tài liệu này. Hãy thử lại.");
        self.open_waiting();
    }

    pub(crate) fn is_working(&self) -> bool {
        self.shell().get_dialog() == Dialog::Opening || !self.editor().get_busy().is_empty()
    }

    pub(crate) fn open_waiting(&self) {
        let waiting = self.waiting.take();
        if !waiting.is_empty() {
            self.open_paths(waiting);
        }
    }

    pub fn open_paths(&self, paths: Vec<PathBuf>) {
        if self.is_working() {
            self.waiting.borrow_mut().extend(paths);
            return;
        }
        if !paths.is_empty() && opens_here(&paths) {
            return self.import_pdfs(paths);
        }
        self.request(paths.into_iter().filter_map(|path| Some(format!("import:{}", path.to_str()?))).collect());
    }

    fn drop_file(&self, path: PathBuf) {
        let accepted = self.shell().get_dropping();
        if !accepted && self.dropped.borrow().is_empty() {
            return;
        }
        self.shell().set_dropping(false);
        let first = self.dropped.borrow().is_empty();
        self.dropped.borrow_mut().push(path);
        if first {
            Timer::single_shot(DROP_BATCH, || App::with_current(|app| app.open_paths(app.dropped.take())));
        }
    }

    fn sign_in(&self) {
        let shell = self.shell();
        shell.set_sign_in_error("".into());
        shell.set_pairing_code("".into());
        let Ok(invitation) = self.core.begin_sign_in() else {
            return self.sign_in_failed("auth/desktop-invalid-request");
        };
        shell.set_signing_in(true);
        shell.set_pairing_code(invitation.code.into());
        self.in_background(
            move |_| open::that_detached(invitation.url).is_ok(),
            |app, opened| {
                if !opened {
                    app.core.cancel_sign_in();
                    app.sign_in_failed("auth/desktop-browser");
                }
            },
        );
    }

    fn sign_out(&self) {
        self.in_background(Core::sign_out, |app, outcome| {
            if outcome.is_err() {
                app.fail(SIGN_OUT_FAILED);
            }
        });
    }

    fn show_drafts(&self) {
        self.in_background(
            |core| core.list_files(&Scope::Drafts),
            |app, files| match files {
                Ok(files) => app.offer_drafts(files.into_iter().filter(|file| file.deleted_at.is_none()).collect()),
                Err(_) => app.fail(crate::messages::LIST_FAILED),
            },
        );
    }

    fn offer_drafts(&self, files: Vec<FileMeta>) {
        let email = self.core.session().map(|session| session.email).unwrap_or_default();
        let rows: Vec<DraftRow> = files.iter().zip(0..).map(|(file, id)| DraftRow { id, name: file.name.as_str().into(), selected: true }).collect();
        self.draft_rows.set_vec(rows);
        self.drafts.replace(files);
        self.shell().set_target_name(self.text.fill("Chọn tài liệu trên thiết bị để đồng bộ với {0}.", &[&email]).into());
        self.count_drafts();
        self.shell().set_dialog(Dialog::Drafts);
    }

    fn count_drafts(&self) {
        let selected = self.draft_rows.iter().filter(|row| row.selected).count();
        self.shell().set_drafts_selected(selected > 0);
        self.shell().set_drafts_label(self.text.fill("Thêm {0} tài liệu", &[&selected.to_string()]).into());
    }

    fn toggle_draft(&self, id: i32) {
        if let Some(mut row) = self.draft_rows.row_data(id as usize) {
            row.selected = !row.selected;
            self.draft_rows.set_row_data(id as usize, row);
            self.count_drafts();
        }
    }

    fn import_drafts(&self) {
        let chosen: Vec<FileMeta> = self.drafts.borrow().iter().zip(self.draft_rows.iter()).filter(|(_, row)| row.selected).map(|(file, _)| file.clone()).collect();
        let scope = self.scope.borrow().clone();
        if scope == Scope::Drafts {
            return;
        }
        self.shell().set_drafts_busy(true);
        let target = scope.clone();
        self.in_background(
            move |core| drafts::copy_into(core, &scope, chosen),
            move |app, outcome| {
                app.shell().set_drafts_busy(false);
                match outcome {
                    Ok(copies) => {
                        app.follow_copies(copies, &target);
                        app.shell().set_dialog(Dialog::None);
                        app.tell(&app.text.t("Đã sao chép các tài liệu đã chọn vào tài khoản. Bản trên thiết bị vẫn được giữ."));
                    }
                    Err(_) => app.fail("Chưa sao chép được tài liệu. Hãy thử lại."),
                }
                app.reload();
            },
        );
    }

    fn pick_files(self: Rc<Self>, images: bool) {
        let extensions: Vec<&str> = if images { IMAGE_EXTENSIONS.to_vec() } else { [DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS].concat() };
        let picker = || rfd::AsyncFileDialog::new().add_filter("Office 23", &extensions);
        let picker = self.home.window().with_winit_window(|window| picker().set_parent(window)).unwrap_or_else(picker);
        let _ = slint::spawn_local(async move {
            if let Some(files) = picker.pick_files().await {
                self.open_paths(files.into_iter().map(|file| file.path().to_owned()).collect());
            }
        });
    }
}

fn on<T>(app: &Rc<App>, action: impl Fn(&App, T) + 'static) -> impl Fn(T) + 'static {
    let app = Rc::downgrade(app);
    move |value| {
        if let Some(app) = app.upgrade() {
            action(&app, value);
        }
    }
}

fn plain(app: &Rc<App>, action: impl Fn(&App) + 'static) -> impl Fn() + 'static {
    let run = on(app, move |app, ()| action(app));
    move || run(())
}

fn connect_files(app: &Rc<App>) {
    let home = &app.home;
    home.on_refresh(plain(app, App::render));
    home.on_toggle_star(on(app, App::toggle_star));
    home.on_trash(on(app, App::trash));
    home.on_restore(on(app, App::restore));
    home.on_duplicate(on(app, App::duplicate));
    home.on_rename(on(app, |app, row| app.ask(row, Dialog::Rename)));
    home.on_remove(on(app, |app, row| app.ask(row, Dialog::Delete)));
    home.on_open(on(app, |app, row| {
        if let Some(file) = app.file(row) {
            app.request(vec![format!("open:{}", file.id)]);
        }
    }));
}

fn connect_shell(app: &Rc<App>) {
    let shell: Shell = app.shell();
    shell.on_request(on(app, |app, request: slint::SharedString| app.request(vec![request.into()])));
    shell.on_sign_in(plain(app, App::sign_in));
    shell.on_cancel_sign_in(plain(app, |app| {
        app.core.cancel_sign_in();
        app.shell().set_signing_in(false);
    }));
    shell.on_sign_out(plain(app, App::sign_out));
    shell.on_sync_now(plain(app, |app| app.core.sync_now()));
    shell.on_show_drafts(plain(app, App::show_drafts));
    shell.on_toggle_draft(on(app, App::toggle_draft));
    shell.on_import_drafts(plain(app, App::import_drafts));
    shell.on_confirm_rename(plain(app, App::rename));
    shell.on_confirm_delete(plain(app, App::remove));
    shell.on_reload(plain(app, App::reload));
    let weak = Rc::downgrade(app);
    shell.on_pick_files(move |images| {
        if let Some(app) = weak.upgrade() {
            app.pick_files(images);
        }
    });
}

fn follow_window(app: &Rc<App>) {
    let weak = Rc::downgrade(app);
    app.home.window().on_winit_window_event(move |_, event| {
        let Some(app) = weak.upgrade() else {
            return EventResult::Propagate;
        };
        match event {
            WindowEvent::HoveredFile(_) => app.shell().set_dropping(app.shell().get_dialog() == Dialog::None),
            WindowEvent::HoveredFileCancelled => app.shell().set_dropping(false),
            WindowEvent::DroppedFile(path) => app.drop_file(path.clone()),
            WindowEvent::CursorMoved { .. } | WindowEvent::MouseInput { .. } | WindowEvent::MouseWheel { .. } | WindowEvent::KeyboardInput { .. } | WindowEvent::Focused(true) => app.note_input(),
            WindowEvent::CloseRequested if !app.may_close() => return EventResult::PreventDefault,
            _ => {}
        }
        EventResult::Propagate
    });
}

pub fn opens_here(paths: &[PathBuf]) -> bool {
    paths.iter().all(|path| is_pdf(path))
}

fn is_pdf(path: &Path) -> bool {
    path.extension().is_some_and(|ending| ending.eq_ignore_ascii_case("pdf"))
}

pub fn connect(app: &Rc<App>) {
    app.shell().on_quit_requested(plain(app, |app| {
        if app.may_close() && slint::quit_event_loop().is_err() {
            eprintln!("home: the event loop had already ended");
        }
    }));
    connect_files(app);
    connect_shell(app);
    follow_window(app);
    crate::desk::connect(app);
}
