use super::ask::Pending;
use super::Paper;
use crate::app::App;
use crate::Ask;
use office_core::{now_ms, Core, FileKind, Scope};
use std::io;
use std::path::{Path, PathBuf};

const ENDING: &str = "copy";
const ASIDE: &str = "kept";
const UNREADABLE: &str = "unreadable";

#[derive(Clone, Default)]
pub struct Recovery {
    folder: Option<PathBuf>,
}

fn owner(scope: &Scope) -> &str {
    match scope {
        Scope::Drafts => "drafts",
        Scope::Account(uid) => uid,
    }
}

fn is_plain(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl Recovery {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder: Some(folder) }
    }

    fn path(&self, scope: &Scope, id: &str) -> Option<PathBuf> {
        let owner = owner(scope);
        (is_plain(owner) && is_plain(id)).then(|| Some(self.folder.as_ref()?.join(format!("{owner}.{id}.{ENDING}"))))?
    }

    pub(crate) fn beside(&self, name: &str) -> Option<PathBuf> {
        Some(self.folder.as_ref()?.parent()?.join(name))
    }

    pub(crate) fn keep(path: &Path, bytes: &[u8]) -> io::Result<()> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let staged = path.with_extension("new");
        std::fs::write(&staged, bytes)?;
        std::fs::rename(&staged, path)
    }

    fn set_aside(&self, scope: &Scope, id: &str) -> io::Result<()> {
        let Some(path) = self.path(scope, id) else { return Ok(()) };
        match std::fs::rename(&path, path.with_extension(format!("{:.0}.{ASIDE}", now_ms()))) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    fn latest(&self, scope: &Scope, id: &str) -> Option<PathBuf> {
        let start = format!("{}.{id}.", owner(scope));
        let belongs = |path: &PathBuf| path.extension().is_some_and(|ending| ending == ASIDE) && path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with(&start));
        std::fs::read_dir(self.folder.as_ref()?).ok()?.filter_map(|entry| Some(entry.ok()?.path())).filter(belongs).max()
    }

    pub(super) fn forget(path: &Path) {
        if let Err(error) = std::fs::remove_file(path) {
            if error.kind() != io::ErrorKind::NotFound {
                eprintln!("recovery: {error}");
            }
        }
    }
}

struct Found {
    path: PathBuf,
    paper: Paper,
}

fn stored_as(core: &Core, scope: &Scope, id: &str, kind: FileKind) -> Option<Vec<u8>> {
    Paper::open(kind, &core.load_content(scope, id).ok()??).ok()??.bytes().ok()
}

fn read_copy(core: &Core, scope: &Scope, id: &str, kind: FileKind, path: PathBuf) -> Option<Found> {
    let bytes = std::fs::read(&path).map_err(|error| eprintln!("recovery: {error}")).ok()?;
    if stored_as(core, scope, id, kind).is_some_and(|stored| stored == bytes) {
        Recovery::forget(&path);
        return None;
    }
    if let Ok(Some(paper)) = Paper::open(kind, &bytes) {
        return Some(Found { path, paper });
    }
    if let Err(error) = std::fs::rename(&path, path.with_extension(UNREADABLE)) {
        eprintln!("recovery: {error}");
    }
    None
}

impl App {
    fn copy_path(&self, id: &str) -> Option<PathBuf> {
        let scope = self.with_tab_of(id, |tab| tab.scope.clone())?;
        self.desk.recovery.borrow().path(&scope, id)
    }

    pub(crate) fn keep_copy(&self, id: &str) -> bool {
        let Some(path) = self.copy_path(id) else { return false };
        let Some(Ok(bytes)) = self.with_tab_of(id, |tab| tab.paper.bytes()) else { return false };
        let kept = Recovery::keep(&path, &bytes);
        if let Err(error) = &kept {
            eprintln!("recovery: {error}");
            if !self.desk.copy_failed.replace(true) {
                self.fail("Chưa giữ được thay đổi trên máy. Hãy bấm Lưu (Ctrl+S) để không mất nội dung.");
            }
        }
        kept.is_ok()
    }

    pub(super) fn forget_copy(&self, id: &str) {
        if let Some(path) = self.copy_path(id) {
            Recovery::forget(&path);
        }
    }

    pub(super) fn offer_recovery(&self, id: &str) {
        let Some(scope) = self.with_tab_of(id, |tab| tab.scope.clone()) else { return };
        let recovery = self.desk.recovery.borrow().clone();
        if let Err(error) = recovery.set_aside(&scope, id) {
            eprintln!("recovery: {error}");
        }
        self.offer_kept_copy(id);
    }

    pub(super) fn offer_kept_copy(&self, id: &str) {
        let Some((scope, kind)) = self.with_tab_of(id, |tab| (tab.scope.clone(), tab.meta.kind)) else { return };
        let Some(path) = self.desk.recovery.borrow().latest(&scope, id) else { return };
        let (id, wanted) = (id.to_owned(), id.to_owned());
        self.in_background(
            move |core| read_copy(core, &scope, &wanted, kind, path),
            move |app, found| {
                let Some(Found { path, paper }) = found else { return };
                if *app.desk.current.borrow() != id || !app.editor().get_open() || app.editor().get_ask() != Ask::None {
                    app.with_tab_of(&id, |tab| tab.unasked = true);
                    return;
                }
                app.question(
                    Ask::Recover,
                    Pending::Recover { id, paper, path },
                    "Mở lại thay đổi chưa lưu?",
                    "Tài liệu này có nội dung bạn soạn lần trước nhưng chưa bấm Lưu.",
                );
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_is_kept_per_account_and_file_and_then_forgotten() {
        let folder = tempfile::tempdir().unwrap();
        let recovery = Recovery::new(folder.path().join("unsaved"));
        let (mine, drafts) = (Scope::Account("u1".to_owned()), Scope::Drafts);
        let path = recovery.path(&mine, "sheet-1").unwrap();
        Recovery::keep(&path, b"one").unwrap();
        Recovery::keep(&path, b"two").unwrap();
        assert_eq!(recovery.latest(&mine, "sheet-1"), None);
        recovery.set_aside(&mine, "sheet-1").unwrap();
        recovery.set_aside(&mine, "sheet-1").unwrap();
        let aside = recovery.latest(&mine, "sheet-1").unwrap();
        assert_eq!(std::fs::read(&aside).unwrap(), b"two");
        assert!(!path.exists());
        assert_eq!((recovery.latest(&drafts, "sheet-1"), recovery.latest(&mine, "sheet")), (None, None));
        Recovery::forget(&aside);
        assert_eq!(recovery.latest(&mine, "sheet-1"), None);
        assert_eq!(recovery.path(&drafts, "../x"), None);
    }
}
