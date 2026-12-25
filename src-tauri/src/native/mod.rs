#[cfg(target_os = "macos")]
mod apple_events;
pub mod calls;
#[cfg(target_os = "linux")]
mod display;
pub mod editor;
mod handover;
mod home;
mod instance;
mod launch;
mod library;
mod updates;

use instance::{Claim, Server};
use launch::{Launch, StartIn};
use crate::open_files;
use std::path::PathBuf;

pub use editor::Editor;
pub use library::Firebase;

pub fn start() -> Option<Editor> {
    let launch = Launch::from_args(std::env::args_os().skip(1));
    let folder = library::folder();
    let server = match claim(folder.as_ref(), &launch) {
        Ok(server) => server,
        Err(Forwarded) => return None,
    };
    let StartIn::Editor(requests) = launch.start else {
        return start_home(&launch, server, launch.start == StartIn::Home);
    };
    Some(Editor::new(server, launch.ready, requests))
}

struct Forwarded;

fn claim(folder: Option<&PathBuf>, launch: &Launch) -> Result<Option<Server>, Forwarded> {
    let Some(folder) = folder.filter(|folder| std::fs::create_dir_all(folder).is_ok()) else {
        return Ok(None);
    };
    if launch.ready.is_some() {
        return Ok(Server::listen(folder).ok());
    }
    match instance::claim(folder, instance::Message::from_environment()) {
        Ok(Claim::Primary(server)) => Ok(Some(server)),
        Ok(Claim::Forwarded) => Err(Forwarded),
        Err(error) => {
            eprintln!("instance: {error}");
            Ok(None)
        }
    }
}

fn editor_instead(launch: &Launch, server: Option<Server>) -> Option<Editor> {
    launch.ready.is_none().then(|| Editor::new(server, None, Vec::new()))
}

fn files_to_open() -> Vec<PathBuf> {
    let message = instance::Message::from_environment();
    open_files::launch_paths(message.args, &message.cwd)
}

fn starts_native(files: &[PathBuf]) -> bool {
    files.is_empty() || office_home::opens_here(files)
}

#[cfg(target_os = "linux")]
use display::supported as display_supported;

#[cfg(not(target_os = "linux"))]
const fn display_supported() -> bool {
    true
}

fn start_home(launch: &Launch, server: Option<Server>, forced: bool) -> Option<Editor> {
    let files = files_to_open();
    let core = if starts_native(&files) && display_supported() { library::open_for_home(forced) } else { None };
    let Some(core) = core else {
        return editor_instead(launch, server);
    };
    match home::run(core, server.as_ref(), launch.ready.clone(), files) {
        Ok(()) => None,
        Err(error) => {
            eprintln!("home: {error}");
            editor_instead(launch, server)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starting_without_a_file_opens_the_native_home() {
        assert!(starts_native(&[]));
    }

    #[test]
    fn only_a_file_the_native_editors_read_opens_the_native_home() {
        assert!(starts_native(&[PathBuf::from("a.docx")]));
        assert!(!starts_native(&[PathBuf::from("a.unknown")]));
    }
}
