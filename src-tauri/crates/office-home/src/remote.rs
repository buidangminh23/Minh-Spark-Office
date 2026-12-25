use crate::app::{on_window_thread, App};
use crate::Dialog;
use slint::winit_030::WinitWindowAccessor;
use slint::ComponentHandle;
use std::path::PathBuf;
use std::time::Duration;

const UPDATE_REQUEST: &str = "view:update";

pub fn quit(pass_on: impl FnOnce(Vec<PathBuf>) + Send + 'static) {
    on_window_thread(move |app| {
        app.forget_given_up();
        pass_on(app.waiting.take());
        let _ = slint::quit_event_loop();
    });
}

pub fn opening_failed() {
    on_window_thread(App::opening_failed);
}

pub fn request(requests: Vec<String>) {
    on_window_thread(move |app| app.request(requests));
}

pub fn open_paths(paths: Vec<PathBuf>) {
    on_window_thread(move |app| app.open_paths(paths));
}

pub fn focus() {
    on_window_thread(|app| {
        app.home.window().with_winit_window(|window| {
            window.set_minimized(false);
            window.focus_window();
        });
    });
}

pub fn offer_update(version: String, idle: Option<Duration>, starting: impl FnOnce() + Send + 'static) {
    on_window_thread(move |app| {
        let shell = app.shell();
        shell.set_update_label(version.into());
        if shell.get_dialog() == Dialog::None && !app.has_documents() && idle.is_some_and(|idle| app.idle_for() >= idle) {
            starting();
            app.request(vec![UPDATE_REQUEST.to_owned()]);
        }
    });
}
