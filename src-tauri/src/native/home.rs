use super::instance::{self, Entry, Message, Reply, Server};
use super::{handover, launch, library, updates};
use crate::open_files;
use office_core::Core;
use office_home::{remote, Options, Preferences, Recovery};
use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const UNSAVED_FOLDER: &str = "unsaved";

fn receive(message: Message, leaving: &AtomicBool) -> Reply {
    if leaving.load(Ordering::SeqCst) {
        return Reply::Busy;
    }
    let paths = open_files::launch_paths(message.args, &message.cwd);
    remote::focus();
    if !paths.is_empty() {
        remote::open_paths(paths);
    }
    Reply::Accepted
}

fn open_editor(core: &Core, leaving: &AtomicBool, own: Option<&Entry>, requests: &[String]) {
    core.stop_engine();
    match handover::start(&launch::editor_args(requests), own) {
        Ok(()) => remote::quit(|paths| {
            if let Some(folder) = library::folder() {
                instance::forward(&folder, paths);
            }
        }),
        Err(error) => {
            eprintln!("editor: {error}");
            if let Err(error) = core.start_engine() {
                eprintln!("engine: {}", error.code());
            }
            leaving.store(false, Ordering::SeqCst);
            remote::opening_failed();
        }
    }
}

fn launcher(core: &Core, leaving: &Arc<AtomicBool>, own: Option<Entry>) -> office_home::Launch {
    let (core, leaving) = (core.clone(), Arc::clone(leaving));
    Box::new(move |requests| {
        leaving.store(true, Ordering::SeqCst);
        let (core, leaving_job, own) = (core.clone(), Arc::clone(&leaving), own.clone());
        let started = std::thread::Builder::new().name("office-handover".to_owned()).spawn(move || open_editor(&core, &leaving_job, own.as_ref(), &requests));
        if let Err(error) = started {
            leaving.store(false, Ordering::SeqCst);
            return Err(error.into());
        }
        Ok(())
    })
}

fn remember_auto_save(path: &Path, on: bool) -> std::io::Result<()> {
    let mut settings: serde_json::Value = serde_json::from_slice(&std::fs::read(path)?)?;
    settings["autoSave"] = on.into();
    library::write(path, settings.to_string().as_bytes())
}

pub fn run(core: Core, server: Option<&Server>, ready: Option<String>, files: Vec<PathBuf>) -> Result<(), Box<dyn Error>> {
    let folder = library::folder().ok_or("no data directory")?;
    let preferences = Preferences::read(&library::home_file(&folder));
    let leaving = Arc::new(AtomicBool::new(false));
    core.start_engine()?;
    if let Some(server) = server {
        let leaving = Arc::clone(&leaving);
        server.on_message(move |message| receive(message, &leaving));
    }
    let entry = server.map(Server::entry);
    #[cfg(target_os = "macos")]
    super::apple_events::receive_documents();
    let recovery = Recovery::new(folder.join(UNSAVED_FOLDER));
    let settings = library::home_file(&folder);
    updates::follow(folder, preferences.auto_update);
    let ended = office_home::run(Options {
        core: core.clone(),
        preferences,
        version: env!("CARGO_PKG_VERSION").to_owned(),
        launch: launcher(&core, &leaving, entry.clone()),
        recovery,
        files,
        auto_save_changed: Box::new(move |on| {
            if let Err(error) = remember_auto_save(&settings, on) {
                eprintln!("settings: {error}");
            }
        }),
        shown: Box::new(move || {
            if let Some(token) = ready {
                handover::announce(&token, entry.as_ref());
            }
        }),
    });
    core.stop_engine();
    #[cfg(target_os = "macos")]
    if ended.is_ok() && !leaving.load(Ordering::SeqCst) {
        crate::bundle_name::rename_legacy_bundle();
    }
    ended
}
