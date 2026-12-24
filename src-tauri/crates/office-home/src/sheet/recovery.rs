use super::ask::Pending;
use crate::app::App;
use crate::Ask;
use office_core::Scope;
use office_sheet::{Document, Opened};
use std::io;
use std::path::{Path, PathBuf};

const ENDING: &str = "sheet";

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

    fn keep(path: &Path, bytes: &[u8]) -> io::Result<()> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let staged = path.with_extension("new");
        std::fs::write(&staged, bytes)?;
        std::fs::rename(&staged, path)
    }

    fn find(&self, scope: &Scope, id: &str) -> Option<Vec<u8>> {
        std::fs::read(self.path(scope, id)?).ok()
    }

    fn forget(path: &Path) {
        if let Err(error) = std::fs::remove_file(path) {
            if error.kind() != io::ErrorKind::NotFound {
                eprintln!("recovery: {error}");
            }
        }
    }
}

impl App {
    fn copy_path(&self, id: &str) -> Option<PathBuf> {
        let scope = self.with_book_of(id, |book| book.scope.clone())?;
        self.desk.recovery.borrow().path(&scope, id)
    }

    pub(super) fn keep_copy(&self, id: &str) {
        let Some(path) = self.copy_path(id) else { return };
        let Some(Ok(bytes)) = self.with_book_of(id, |book| book.document.bytes()) else { return };
        let kept = Recovery::keep(&path, &bytes);
        if let Err(error) = kept {
            eprintln!("recovery: {error}");
            if !self.desk.copy_failed.replace(true) {
                self.fail("Chưa giữ được thay đổi trên máy. Hãy bấm Lưu (Ctrl+S) để không mất nội dung.");
            }
        }
    }

    pub(super) fn forget_copy(&self, id: &str) {
        if let Some(path) = self.copy_path(id) {
            Recovery::forget(&path);
        }
    }

    pub(super) fn offer_recovery(&self, id: &str) {
        let kept = self.with_book_of(id, |book| (book.scope.clone(), book.document.bytes()));
        let Some((scope, Ok(current))) = kept else { return };
        let Some(bytes) = self.desk.recovery.borrow().find(&scope, id) else { return };
        if bytes == current {
            return self.forget_copy(id);
        }
        match Document::open(&bytes) {
            Ok(Opened::Ready(document)) => self.question(
                Ask::Recover,
                Pending::Recover { id: id.to_owned(), document },
                "Mở lại thay đổi chưa lưu?",
                "Bảng tính này có nội dung bạn soạn lần trước nhưng chưa bấm Lưu.",
            ),
            Ok(Opened::NeedsFullEditor(_)) | Err(_) => eprintln!("recovery: the copy of {id} cannot be read and was left in place"),
        }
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
        assert_eq!(recovery.find(&mine, "sheet-1").as_deref(), Some(&b"two"[..]));
        assert_eq!(recovery.find(&drafts, "sheet-1"), None);
        Recovery::forget(&path);
        assert_eq!(recovery.find(&mine, "sheet-1"), None);
        assert_eq!(recovery.path(&drafts, "../x"), None);
    }
}
