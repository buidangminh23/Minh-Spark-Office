use super::instance::{self, Message, Reply, Server};
use super::{handover, launch, library};
use crate::{close_guard, open_files};
use office_core::{Core, CoreError, Subscription};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Emitter, Manager};

const CORE_EVENT: &str = "office-library";
const IMPORT: &str = "import:";
pub const MAIN: &str = "main";
const DOCUMENT_WINDOW: &str = "window-";

struct Opened {
    core: Core,
    _events: Subscription,
}

pub struct Editor {
    server: Option<Server>,
    ready: Mutex<Option<String>>,
    requests: Mutex<Vec<String>>,
    opened: Mutex<Option<Opened>>,
    held: Mutex<HashMap<String, HeldFiles>>,
    leaving: AtomicBool,
}

struct HeldFiles {
    window: String,
    ids: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Failure {
    code: String,
    message: String,
}

impl Failure {
    pub fn new(code: &str, message: &str) -> Self {
        Self { code: code.to_owned(), message: message.to_owned() }
    }
}

impl From<CoreError> for Failure {
    fn from(error: CoreError) -> Self {
        Self { code: error.code().to_owned(), message: error.to_string() }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn uses_library(window: &str) -> bool {
    window == MAIN || window.starts_with(DOCUMENT_WINDOW)
}

fn receive(app: &AppHandle, message: Message) -> Reply {
    if app.state::<Editor>().leaving.load(Ordering::SeqCst) {
        return Reply::Busy;
    }
    open_files::queue_arguments(app, message.args, &message.cwd);
    show_main(app);
    Reply::Accepted
}

impl Editor {
    pub fn new(server: Option<Server>, ready: Option<String>, requests: Vec<String>) -> Self {
        Self { server, ready: Mutex::new(ready), requests: Mutex::new(requests), opened: Mutex::default(), held: Mutex::default(), leaving: AtomicBool::new(false) }
    }

    pub fn owns_instance(&self) -> bool {
        self.server.is_some()
    }

    pub fn attach(app: &AppHandle) {
        let editor = app.state::<Editor>();
        let (imports, requests): (Vec<String>, Vec<String>) = lock(&editor.requests).drain(..).partition(|request| request.starts_with(IMPORT));
        *lock(&editor.requests) = requests;
        let paths: Vec<PathBuf> = imports.iter().map(|request| PathBuf::from(&request[IMPORT.len()..])).collect();
        if !paths.is_empty() {
            open_files::queue_paths(app, paths);
        }
        if let Some(server) = &editor.server {
            let app = app.clone();
            server.on_message(move |message| receive(&app, message));
        }
    }

    pub fn page_loaded(app: &AppHandle) {
        if let Some(token) = lock(&app.state::<Editor>().ready).take() {
            let entry = app.state::<Editor>().server.as_ref().map(Server::entry);
            handover::announce(&token, entry.as_ref());
        }
    }

    pub fn take_requests(&self) -> Vec<String> {
        std::mem::take(&mut lock(&self.requests))
    }

    pub fn core(&self) -> Result<Core, Failure> {
        lock(&self.opened).as_ref().map(|opened| opened.core.clone()).ok_or_else(|| Failure::new("library/closed", "library is not open"))
    }

    pub fn open(&self, app: &AppHandle, firebase: library::Firebase) -> Result<Core, Failure> {
        let mut opened = lock(&self.opened);
        if let Some(opened) = opened.as_ref() {
            return Ok(opened.core.clone());
        }
        let core = library::open_for_editor(firebase).map_err(library::unavailable)?;
        let app = app.clone();
        let events = core.subscribe(move |event| {
            let _ = app.emit_to(MAIN, CORE_EVENT, event);
        });
        *opened = Some(Opened { core: core.clone(), _events: events });
        Ok(core)
    }

    pub fn save_home(settings: &Value) -> Result<(), Failure> {
        let folder = library::folder().ok_or_else(|| Failure::new("store/no-folder", "data directory"))?;
        library::write(&library::home_file(&folder), settings.to_string().as_bytes()).map_err(|error| CoreError::from(error).into())
    }

    fn may_leave(app: &AppHandle) -> bool {
        app.webview_windows().iter().all(|(label, window)| label == MAIN || !window.is_visible().unwrap_or(true))
    }

    pub fn go_home(&self, app: &AppHandle) -> Result<(), Failure> {
        let core = self.core()?;
        if !Self::may_leave(app) {
            return Err(Failure::new("home/busy", "another window is open"));
        }
        if self.leaving.swap(true, Ordering::SeqCst) {
            return Err(Failure::new("home/busy", "already leaving"));
        }
        core.stop_engine();
        if let Err(error) = handover::start(&[launch::HOME.to_owned()], self.server.as_ref().map(Server::entry).as_ref()) {
            self.leaving.store(false, Ordering::SeqCst);
            core.start_engine()?;
            return Err(Failure::new("home/failed", &error.kind().to_string()));
        }
        close_guard::approve(app);
        crate::RESTARTING.store(true, Ordering::SeqCst);
        if let Some(folder) = library::folder() {
            instance::forward(&folder, open_files::take_waiting(app));
        }
        app.exit(0);
        Ok(())
    }

    fn update_held(&self, change: impl FnOnce(&mut HashMap<String, HeldFiles>)) {
        let mut held = lock(&self.held);
        change(&mut held);
        let ids: Vec<String> = held.values().flat_map(|files| files.ids.iter().cloned()).collect();
        if let Ok(core) = self.core() {
            core.set_open_files(&ids);
        }
    }

    pub fn set_open(&self, window: &str, holder: String, ids: Vec<String>) {
        self.update_held(|held| drop(held.insert(holder, HeldFiles { window: window.to_owned(), ids })));
    }

    pub fn release(app: &AppHandle, window: &str) {
        app.state::<Editor>().update_held(|held| held.retain(|_, files| files.window != window));
    }
}
