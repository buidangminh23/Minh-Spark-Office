use super::instance::Entry;
use super::launch::ready_arg;
use super::library;
use std::io::{Error, ErrorKind, Result};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

const READY_LIMIT: Duration = Duration::from_secs(30);
const READY_CHECK: Duration = Duration::from_millis(40);

fn ready_file(folder: &Path, token: &str) -> PathBuf {
    folder.join(format!("ready-{token}"))
}

pub fn announce(token: &str, entry: Option<&Entry>) {
    if let Some(entry) = entry {
        entry.take_back();
    }
    let written = library::folder().map(|folder| std::fs::write(ready_file(&folder, token), b""));
    if let Some(Err(error)) = written {
        eprintln!("handover: {}", error.kind());
    }
}

pub fn allow_foreground(process: u32) {
    #[cfg(windows)]
    let _ = unsafe { windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(process) };
    #[cfg(not(windows))]
    let _ = process;
}

fn wait_until_ready(child: &mut Child, ready: &Path) -> Result<()> {
    let started = Instant::now();
    while started.elapsed() < READY_LIMIT {
        if ready.exists() {
            return Ok(());
        }
        if child.try_wait()?.is_some() {
            return Err(Error::new(ErrorKind::BrokenPipe, "the next window ended early"));
        }
        std::thread::sleep(READY_CHECK);
    }
    child.kill()?;
    child.wait()?;
    Err(ErrorKind::TimedOut.into())
}

pub fn start(args: &[String], own: Option<&Entry>) -> Result<()> {
    let folder = library::folder().ok_or(ErrorKind::NotFound)?;
    let token = uuid::Uuid::new_v4().to_string();
    let ready = ready_file(&folder, &token);
    let program = tauri::process::current_binary(&tauri::Env::default())?;
    let mut child = Command::new(program).args(args).arg(ready_arg(&token)).spawn()?;
    allow_foreground(child.id());
    let outcome = wait_until_ready(&mut child, &ready);
    let _ = std::fs::remove_file(&ready);
    if let (Err(_), Some(own)) = (&outcome, own) {
        own.take_back();
    }
    outcome
}
