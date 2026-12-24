use super::instance::{Message, Reply, Server};
use super::{handover, launch, library, updates};
use crate::open_files;
use office_core::Core;
use office_home::{remote, Options, Preferences};
use std::error::Error;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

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

fn open_editor(core: &Core, leaving: &AtomicBool, requests: &[String]) {
    core.stop_engine();
    match handover::start(&launch::editor_args(requests)) {
        Ok(()) => remote::quit(),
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

fn launcher(core: &Core, leaving: &Arc<AtomicBool>) -> office_home::Launch {
    let (core, leaving) = (core.clone(), Arc::clone(leaving));
    Box::new(move |requests| {
        leaving.store(true, Ordering::SeqCst);
        let (core, leaving_job) = (core.clone(), Arc::clone(&leaving));
        let started = std::thread::Builder::new().name("office-handover".to_owned()).spawn(move || open_editor(&core, &leaving_job, &requests));
        if let Err(error) = started {
            leaving.store(false, Ordering::SeqCst);
            return Err(error.into());
        }
        Ok(())
    })
}

pub fn run(core: Core, server: Option<&Server>, ready: Option<String>) -> Result<(), Box<dyn Error>> {
    let folder = library::folder().ok_or("no data directory")?;
    let preferences = Preferences::read(&library::home_file(&folder));
    let leaving = Arc::new(AtomicBool::new(false));
    core.start_engine()?;
    if let Some(server) = server {
        let leaving = Arc::clone(&leaving);
        server.on_message(move |message| receive(message, &leaving));
    }
    #[cfg(target_os = "macos")]
    super::apple_events::receive_documents();
    updates::follow(folder, preferences.auto_update);
    let ended = office_home::run(Options {
        core: core.clone(),
        preferences,
        version: env!("CARGO_PKG_VERSION").to_owned(),
        launch: launcher(&core, &leaving),
        shown: Box::new(move || {
            if let Some(token) = ready {
                handover::announce(&token);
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
