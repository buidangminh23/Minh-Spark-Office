use office_core::{now_ms, Core, CoreConfig, Endpoints, FileKind, FileMeta, FirebaseConfig, Scope};
use office_home::{run, sample, Options, Preferences, Recovery};
use std::{error::Error, path::PathBuf};

const NOWHERE: &str = "http://127.0.0.1:9";

fn main() -> Result<(), Box<dyn Error>> {
    let data_dir = PathBuf::from(std::env::args().nth(1).ok_or("usage: sample <empty data dir> [preferences.json] [--empty]")?);
    let preferences = std::env::args().nth(2).map_or_else(Preferences::default, |path| Preferences::read(path.as_ref()));
    let endpoints = Endpoints { identity: NOWHERE.to_owned(), token: NOWHERE.to_owned(), firestore: NOWHERE.to_owned() };
    let core = Core::open(CoreConfig { data_dir, firebase: FirebaseConfig { api_key: "sample".to_owned(), project_id: "sample".to_owned() }, endpoints })?;
    if !std::env::args().any(|argument| argument == "--empty") && core.list_files(&Scope::Drafts)?.is_empty() {
        for file in sample::files(now_ms()) {
            core.save_file(&Scope::Drafts, file, Some(b"{}"))?;
        }
    }
    if let Some(path) = std::env::var_os("SAMPLE_SHEET") {
        let content = std::fs::read(path)?;
        let file = sample::files(now_ms()).into_iter().find(|file| file.kind == FileKind::Sheet).ok_or("no sample sheet")?;
        core.save_file(&Scope::Drafts, FileMeta { id: "sheet-sample".to_owned(), name: "Báo giá vật tư.xlsx".to_owned(), ..file }, Some(&content))?;
    }
    run(Options { core, preferences, version: "0.0.0".to_owned(), launch: Box::new(|_| Ok(())), recovery: Recovery::default(), auto_save_changed: Box::new(|_| {}), shown: Box::new(|| {}) })
}
