use office_core::{now_ms, Core, CoreConfig, Endpoints, FileKind, FileMeta, FirebaseConfig, Scope};
use office_home::{run, sample, Options, Preferences, Recovery};
use std::{error::Error, path::PathBuf};

const SAMPLES: [(&str, FileKind, &str, &str); 4] = [("SAMPLE_SHEET", FileKind::Sheet, "sheet-sample", "Báo giá vật tư.xlsx"), ("SAMPLE_PDF", FileKind::Pdf, "pdf-sample", "Hồ sơ mẫu.pdf"), ("SAMPLE_SLIDE", FileKind::Slide, "slide-sample", "Kế hoạch năm.pptx"), ("SAMPLE_DOC", FileKind::Doc, "doc-sample", "Biên bản mẫu.docx")];
const NOWHERE: &str = "http://127.0.0.1:9";

fn stored(kind: FileKind, file: Vec<u8>) -> Result<Vec<u8>, Box<dyn Error>> {
    if kind != FileKind::Pdf {
        return Ok(file);
    }
    let mut document = office_pdf::Document::blank()?;
    document.replace(file)?;
    Ok(document.bytes()?)
}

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
    for (variable, kind, id, name) in SAMPLES {
        let Some(path) = std::env::var_os(variable) else { continue };
        let content = stored(kind, std::fs::read(path)?)?;
        let file = sample::files(now_ms()).into_iter().find(|file| file.kind == kind).ok_or("no sample of this kind")?;
        core.save_file(&Scope::Drafts, FileMeta { id: id.to_owned(), name: name.to_owned(), ..file }, Some(&content))?;
        for label in ["Bản nháp đầu", "Sau khi sửa ngân sách", "Bản gửi duyệt"] {
            core.save_version(&Scope::Drafts, id, &content, Some(label))?;
        }
    }
    run(Options { core, preferences, version: "0.0.0".to_owned(), launch: Box::new(|_| Ok(())), recovery: Recovery::default(), files: std::env::var_os("SAMPLE_FILE").map(PathBuf::from).into_iter().collect(), auto_save_changed: Box::new(|_| {}), shown: Box::new(|| {}) })
}
