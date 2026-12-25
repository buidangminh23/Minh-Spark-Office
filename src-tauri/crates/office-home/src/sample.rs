use office_core::{FileKind, FileMeta};
use serde::Deserialize;

const HOUR_MS: f64 = 3_600_000.0;
const YOUNGEST_MS: f64 = 600_000.0;

#[derive(Deserialize)]
struct SampleFile {
    name: String,
    kind: FileKind,
    hours: f64,
    starred: bool,
    trashed: bool,
}

pub fn files(now: f64) -> Vec<FileMeta> {
    let samples: Vec<SampleFile> = serde_json::from_str(include_str!("sample.json")).expect("sample.json is valid");
    let build = |(index, sample): (usize, SampleFile)| {
        let updated_at = now - sample.hours * HOUR_MS - YOUNGEST_MS;
        FileMeta {
            id: format!("sample-{index}"),
            name: sample.name,
            kind: sample.kind,
            created_at: updated_at,
            updated_at,
            opened_at: updated_at,
            starred: sample.starred,
            deleted_at: sample.trashed.then_some(updated_at),
            size: 1024.0,
            preview: String::new(),
        }
    };
    samples.into_iter().enumerate().map(build).collect()
}
