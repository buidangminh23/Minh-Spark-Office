#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(not(any(target_os = "macos", windows)))]
#[path = "viewer.rs"]
mod platform;

use crate::PrintError;
use std::sync::Arc;

pub struct Job {
    pub file: Arc<Vec<u8>>,
    pub title: String,
    pub window: isize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    Cancelled,
    Opened,
}

pub fn print(job: Job, done: impl FnOnce(Result<Outcome, PrintError>) + Send + 'static) {
    platform::print(job, Box::new(done));
}

type Done = Box<dyn FnOnce(Result<Outcome, PrintError>) + Send>;
