use crate::library::{kind_index, updated_label, Library, Listing};
use crate::messages::{self, ACTION_FAILED, LIST_FAILED};
use crate::prefs::Preferences;
use crate::text::Translator;
use crate::{Dialog, DraftRow, FileRow, Home, Shell, Theme, ToastRow, Words};
use office_core::{now_ms, Core, CoreEvent, FileMeta, Result, Scope, Session, SignInEvent};
use slint::winit_030::WinitWindowAccessor;
use slint::{Color, ComponentHandle, Global, Model, ModelRc, Timer, TimerMode, VecModel};
use std::cell::{Cell, RefCell};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

const TOAST_TIME: Duration = Duration::from_millis(3200);
const ERROR_TOAST_TIME: Duration = Duration::from_secs(6);
const MAX_TOASTS: usize = 4;
const AGE_REFRESH: Duration = Duration::from_secs(60);
const SOFT_ACCENT_SHARE: f32 = 0.1;
const HOVER_ACCENT_SHARE: f32 = 0.84;

pub type Launch = Box<dyn Fn(Vec<String>) -> Result<()>>;

pub struct App {
    pub(crate) home: Home,
    pub(crate) core: Core,
    pub(crate) text: Translator,
    pub(crate) library: RefCell<Library>,
    pub(crate) scope: RefCell<Scope>,
    pub(crate) target: RefCell<Option<String>>,
    pub(crate) drafts: RefCell<Vec<FileMeta>>,
    pub(crate) draft_rows: Rc<VecModel<DraftRow>>,
    pub(crate) dropped: RefCell<Vec<PathBuf>>,
    pub(crate) waiting: RefCell<Vec<PathBuf>>,
    pub(crate) launch: Launch,
    pub(crate) threaded: bool,
    pub(crate) desk: crate::desk::Desk,
    pub(crate) grid: crate::sheet::Grid,
    pub(crate) reader: crate::pdf::Screen,
    pub(crate) slides_screen: crate::slide::Screen,
    pub(crate) doc_screen: crate::doc::Screen,
    toasts: Rc<VecModel<ToastRow>>,
    next_toast: Cell<i32>,
    loading: Cell<bool>,
    load_again: Cell<bool>,
    ages: Timer,
    last_input: Cell<Instant>,
}

thread_local! {
    static CURRENT: RefCell<Option<Rc<App>>> = const { RefCell::new(None) };
}

pub(crate) fn on_window_thread(action: impl FnOnce(&App) + Send + 'static) {
    let _ = slint::invoke_from_event_loop(move || App::with_current(action));
}

pub fn close() {
    CURRENT.take();
}

fn mix((red, green, blue): (u8, u8, u8), share: f32, other: f32) -> Color {
    let blend = |channel: u8| (f32::from(channel) * share + other * (1.0 - share)).round() as u8;
    Color::from_rgb_u8(blend(red), blend(green), blend(blue))
}

impl App {
    pub fn new(home: Home, core: Core, preferences: &Preferences, launch: Launch, threaded: bool) -> Rc<Self> {
        let app = Rc::new(Self {
            home,
            scope: RefCell::new(core.active_scope()),
            core,
            text: Translator::new(preferences.language),
            library: RefCell::default(),
            target: RefCell::default(),
            drafts: RefCell::default(),
            draft_rows: Rc::default(),
            dropped: RefCell::default(),
            waiting: RefCell::default(),
            launch,
            threaded,
            desk: crate::desk::Desk::default(),
            grid: crate::sheet::Grid::default(),
            reader: crate::pdf::Screen::default(),
            slides_screen: crate::slide::Screen::default(),
            doc_screen: crate::doc::Screen::default(),
            toasts: Rc::default(),
            next_toast: Cell::new(0),
            loading: Cell::new(false),
            load_again: Cell::new(false),
            ages: Timer::default(),
            last_input: Cell::new(Instant::now()),
        });
        CURRENT.set(Some(app.clone()));
        app.apply(preferences);
        app.show_session(app.core.session().as_ref());
        app.reload();
        let weak = Rc::downgrade(&app);
        app.ages.start(TimerMode::Repeated, AGE_REFRESH, move || {
            if let Some(app) = weak.upgrade() {
                app.render();
            }
        });
        app
    }

    pub(crate) fn with_current(action: impl FnOnce(&App)) {
        if let Some(app) = CURRENT.with_borrow(Clone::clone) {
            action(&app);
        }
    }

    pub(crate) fn shell(&self) -> Shell<'_> {
        self.home.global::<Shell>()
    }

    pub(crate) fn note_input(&self) {
        self.last_input.set(Instant::now());
    }

    pub(crate) fn idle_for(&self) -> Duration {
        self.last_input.get().elapsed()
    }

    fn apply(&self, preferences: &Preferences) {
        let translator = Translator::new(preferences.language);
        self.home.global::<Words>().on_t(move |text| translator.t(&text).into());
        self.use_autocorrect(preferences.autocorrect.clone());
        let shell = self.shell();
        shell.set_recent_count(preferences.recent_count);
        shell.set_home_apps(ModelRc::new(VecModel::from(preferences.home_apps.to_vec())));
        shell.set_toasts(ModelRc::from(self.toasts.clone()));
        shell.set_drafts(ModelRc::from(self.draft_rows.clone()));
        if let Some(accent) = preferences.accent {
            let theme = Theme::get(&self.home);
            theme.set_blue(mix(accent, 1.0, 0.0));
            theme.set_blue_hover(mix(accent, HOVER_ACCENT_SHARE, 0.0));
            theme.set_blue_soft(mix(accent, SOFT_ACCENT_SHARE, 255.0));
        }
    }

    pub(crate) fn in_background<T: Send + 'static>(&self, job: impl FnOnce(&Core) -> T + Send + 'static, done: impl FnOnce(&App, T) + Send + 'static) {
        if !self.threaded {
            return done(self, job(&self.core));
        }
        let core = self.core.clone();
        let started = std::thread::Builder::new().name("office-home-job".to_owned()).spawn(move || {
            match catch_unwind(AssertUnwindSafe(|| job(&core))) {
                Ok(outcome) => on_window_thread(move |app| done(app, outcome)),
                Err(_) => on_window_thread(Self::job_broke),
            }
        });
        if started.is_err() {
            self.job_broke();
        }
    }

    fn job_broke(&self) {
        self.loading.set(false);
        self.shell().set_drafts_busy(false);
        self.free_desk();
        self.fail(ACTION_FAILED);
        self.open_waiting();
    }

    pub fn reload(&self) {
        if self.loading.replace(true) {
            self.load_again.set(true);
            return;
        }
        let read = |core: &Core| {
            let scope = core.active_scope();
            let files = core.list_files(&scope);
            (scope, files)
        };
        self.in_background(read, |app, (scope, files)| {
            app.loading.set(false);
            app.show_files(scope, files);
            if app.load_again.replace(false) {
                app.reload();
            }
        });
    }

    fn show_files(&self, scope: Scope, files: Result<Vec<FileMeta>>) {
        let failed = files.is_err();
        self.shell().set_load_error(if failed { self.text.t(LIST_FAILED).into() } else { "".into() });
        let same_scope = *self.scope.borrow() == scope;
        match files {
            Ok(files) => self.library.borrow_mut().replace(files),
            Err(_) if same_scope => {}
            Err(_) => self.library.borrow_mut().replace(Vec::new()),
        }
        self.scope.replace(scope);
        self.render();
        self.follow_library();
    }

    pub fn render(&self) {
        let (home, library, now) = (&self.home, self.library.borrow(), now_ms());
        let query = home.get_query();
        let listing = Listing { view: home.get_view(), kind_tab: home.get_kind_tab(), sort: home.get_sort(), starred_only: home.get_starred_only(), query: query.trim() };
        let row = |file: &FileMeta| FileRow {
            id: library.row_of(file),
            name: file.name.as_str().into(),
            preview: file.preview.as_str().into(),
            kind: kind_index(file.kind),
            updated: updated_label(&self.text, file.updated_at, now).into(),
            starred: file.starred,
            trashed: file.deleted_at.is_some(),
        };
        let rows: Vec<FileRow> = library.list(&listing).into_iter().map(row).collect();
        home.set_heading(listing.heading(&self.text).into());
        home.set_summary(listing.summary(&self.text, rows.len()).into());
        home.set_empty_hint(listing.empty_hint(&self.text).into());
        home.set_more_label(self.text.fill("Xem tất cả {0} tài liệu", &[&rows.len().to_string()]).into());
        home.set_trash_count(library.trash_count());
        home.set_files(ModelRc::new(VecModel::from(rows)));
    }

    pub fn show_session(&self, session: Option<&Session>) {
        let shell = self.shell();
        shell.set_signed_in(session.is_some());
        shell.set_account_error("".into());
        let Some(session) = session else {
            return self.show_sync();
        };
        let name = if session.display_name.is_empty() { self.text.t("Tài khoản Google") } else { session.display_name.clone() };
        let label = if session.display_name.is_empty() { &session.email } else { &session.display_name };
        let initial: String = label.chars().next().into_iter().flat_map(char::to_uppercase).collect();
        shell.set_initial(initial.into());
        shell.set_account_name(name.into());
        shell.set_account_email(session.email.as_str().into());
        self.show_sync();
    }

    fn show_sync(&self) {
        let (shell, status) = (self.shell(), self.core.sync_status());
        let signed_in = shell.get_signed_in();
        let text = if signed_in { messages::sync_text(&status) } else { messages::DRAFT };
        let note = status.message.filter(|_| signed_in).unwrap_or_default();
        shell.set_sync(text.mode);
        shell.set_sync_short(self.text.t(text.short).into());
        shell.set_sync_title(self.text.t(if signed_in { text.short } else { "Bản nháp trên thiết bị" }).into());
        shell.set_sync_detail(self.text.t(text.detail).into());
        shell.set_sync_note(self.text.t(&note).into());
    }

    pub fn follow_core(&self) -> office_core::Subscription {
        self.core.subscribe(|event| on_window_thread(move |app| app.handle(event)))
    }

    pub(crate) fn handle(&self, event: CoreEvent) {
        match event {
            CoreEvent::FilesChanged(scope) if scope == self.core.active_scope() => self.reload(),
            CoreEvent::FilesChanged(_) => {}
            CoreEvent::SyncStatus(_) => self.show_sync(),
            CoreEvent::SessionChanged(session) => {
                self.forget_target();
                self.show_session(session.as_ref());
                self.reload();
            }
            CoreEvent::SignIn(SignInEvent::Completed(_)) => {
                self.shell().set_signing_in(false);
                if self.shell().get_dialog() != Dialog::Opening {
                    self.shell().set_dialog(Dialog::None);
                }
                self.home.window().with_winit_window(|window| window.focus_window());
            }
            CoreEvent::SignIn(SignInEvent::Failed(code)) => self.sign_in_failed(&code),
        }
    }

    fn forget_target(&self) {
        self.target.take();
        if matches!(self.shell().get_dialog(), Dialog::Rename | Dialog::Delete | Dialog::Drafts) {
            self.shell().set_dialog(Dialog::None);
        }
    }

    pub(crate) fn sign_in_failed(&self, code: &str) {
        self.shell().set_signing_in(false);
        self.shell().set_sign_in_error(self.text.t(messages::sign_in_error(code)).into());
    }

    pub(crate) fn tell(&self, text: &str) {
        self.toast(text, false);
    }

    pub(crate) fn fail(&self, message: &str) {
        self.toast(&self.text.t(message), true);
    }

    fn toast(&self, text: &str, error: bool) {
        let id = self.next_toast.replace(self.next_toast.get().wrapping_add(1));
        if self.toasts.row_count() == MAX_TOASTS {
            self.toasts.remove(0);
        }
        self.toasts.push(ToastRow { id, text: text.into(), error });
        let toasts = self.toasts.clone();
        Timer::single_shot(if error { ERROR_TOAST_TIME } else { TOAST_TIME }, move || {
            if let Some(index) = toasts.iter().position(|toast| toast.id == id) {
                toasts.remove(index);
            }
        });
    }
}
