use super::{Done, Job, Outcome};
use crate::PrintError;
use std::io::Error;

fn show(job: &Job) -> Result<Outcome, Error> {
    let folder = std::env::temp_dir().join("office-23-print");
    std::fs::create_dir_all(&folder)?;
    let path = folder.join(format!("{}.pdf", std::process::id()));
    std::fs::write(&path, job.file.as_slice())?;
    open::that_detached(&path)?;
    Ok(Outcome::Opened)
}

pub fn print(job: Job, done: Done) {
    done(show(&job).map_err(|error| PrintError::Failed(error.to_string())));
}
