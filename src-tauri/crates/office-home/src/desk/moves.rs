use super::Paper;
use crate::app::App;
use crate::pdf::Reader;
use crate::{drafts, Dialog};
use office_core::{now_ms, Core, FileKind, FileMeta, Result, Scope};
use std::path::{Path, PathBuf};

const MOVE_FAILED: &str = "Chưa sao chép được tài liệu. Hãy thử lại.";

pub(super) fn first_meta(name: String, kind: FileKind, preview: &str, size: usize) -> FileMeta {
    let now = now_ms();
    let meta = FileMeta { id: String::new(), name, kind, created_at: now, updated_at: now, opened_at: now, starred: false, deleted_at: None, size: size as f64, preview: preview.to_owned() };
    FileMeta { id: drafts::new_file_id(&meta), ..meta }
}

fn read_pdf(path: &Path) -> Option<(String, Vec<u8>, Paper)> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let file = std::fs::read(path).map_err(|error| eprintln!("desk: {error}")).ok()?;
    let reader = Reader::from_file(file).map_err(|error| eprintln!("desk: {error}")).ok()?;
    let paper = Paper::Pdf(Box::new(reader));
    Some((name, paper.bytes().ok()?, paper))
}

fn import_pdf(core: &Core, scope: &Scope, path: &Path) -> Option<(FileMeta, Paper)> {
    let (name, bytes, paper) = read_pdf(path)?;
    let facts = paper.facts();
    let meta = first_meta(name, facts.kind, facts.preview, bytes.len());
    core.save_file(scope, meta.clone(), Some(&bytes)).map_err(|error| eprintln!("desk: {}", error.code())).ok()?;
    Some((meta, paper))
}

impl App {
    pub(crate) fn import_pdfs(&self, paths: Vec<PathBuf>) {
        self.shell().set_dialog(Dialog::Opening);
        let scope = self.scope.borrow().clone();
        let target = scope.clone();
        self.in_background(
            move |core| paths.into_iter().map(|path| import_pdf(core, &target, &path).ok_or(path)).collect::<Vec<_>>(),
            move |app, files| {
                app.shell().set_dialog(Dialog::None);
                let mut refused = Vec::new();
                for file in files {
                    match file {
                        Ok((meta, paper)) => app.show_document(meta, scope.clone(), paper),
                        Err(path) => refused.push(path),
                    }
                }
                app.request(refused.iter().filter_map(|path| Some(format!("import:{}", path.to_str()?))).collect());
                app.open_waiting();
            },
        );
    }

    pub(crate) fn put_away(&self, id: &str, then: impl FnOnce(&Self) + 'static) {
        let close = |app: &Self, id: &str| {
            app.forget_copy(id);
            app.drop_document(id);
        };
        match self.with_tab_of(id, |tab| tab.saving || tab.paper.is_changed()) {
            None => then(self),
            Some(false) => {
                close(self, id);
                then(self);
            }
            Some(true) => {
                let kept = id.to_owned();
                self.save(
                    id,
                    Box::new(move |app, saved| {
                        if !saved {
                            return app.fail(super::save::SAVE_FAILED);
                        }
                        close(app, &kept);
                        then(app);
                    }),
                );
            }
        }
    }

    pub(crate) fn follow_copies(&self, copies: Vec<(String, FileMeta)>, scope: &Scope) {
        for (old, meta) in copies {
            if self.with_tab_of(&old, |_| ()).is_some() {
                self.move_tab(&old, meta, scope);
            }
        }
        self.show_documents();
    }

    fn move_tab(&self, old: &str, meta: FileMeta, scope: &Scope) {
        self.forget_copy(old);
        let id = meta.id.clone();
        let changed = self.with_tab_of(old, |tab| {
            tab.meta = meta;
            tab.scope = scope.clone();
            let interrupted = std::mem::take(&mut tab.running);
            tab.after.splice(0..0, interrupted);
            (tab.paper.is_changed(), std::mem::take(&mut tab.saving))
        });
        if *self.desk.current.borrow() == old {
            self.desk.current.replace(id.clone());
        }
        self.core.set_open_files(&self.open_ids());
        match changed {
            Some((_, true)) => self.save(&id, Box::new(|_, _| {})),
            Some((true, false)) => {
                self.keep_copy(&id);
                self.store_soon();
            }
            _ => {}
        }
    }

    pub(super) fn bring_here(&self, then: impl FnOnce(&Self) + Send + 'static) {
        let here = self.core.active_scope();
        let Some((scope, meta)) = self.with_tab(|tab| (tab.scope.clone(), tab.meta.clone())) else { return };
        if scope == here {
            return then(self);
        }
        if scope != Scope::Drafts {
            return self.fail("Tài liệu này thuộc tài khoản đã đăng xuất. Hãy đăng nhập lại tài khoản đó để dùng tính năng này.");
        }
        let target = here.clone();
        self.in_background(
            move |core| drafts::copy_into(core, &target, vec![meta]),
            move |app, copies: Result<Vec<_>>| match copies {
                Ok(copies) if !copies.is_empty() => {
                    app.follow_copies(copies, &here);
                    then(app);
                }
                _ => app.fail(MOVE_FAILED),
            },
        );
    }

    pub(crate) fn free_desk(&self) {
        self.editor().set_busy("".into());
        if self.shell().get_dialog() == Dialog::Opening && !self.desk.leaving.get() {
            self.shell().set_dialog(Dialog::None);
        }
        let mut stopped = Vec::new();
        for tab in self.desk.tabs.borrow_mut().iter_mut() {
            if std::mem::take(&mut tab.saving) {
                stopped.append(&mut tab.running);
            }
        }
        stopped.into_iter().for_each(|then| then(self, false));
        self.show_state();
    }
}

#[cfg(test)]
mod tests {
    use crate::sheet::tests::{bench, Bench};
    use crate::{drafts, Act, SaveState};
    use office_core::{MetaPatch, Scope};

    fn account() -> Scope {
        Scope::Account("tester".to_owned())
    }

    fn current(bench: &Bench) -> String {
        bench.app.desk.current.borrow().clone()
    }

    fn open_ids(bench: &Bench) -> Vec<String> {
        bench.app.open_ids()
    }

    #[test]
    fn a_pdf_from_the_disk_opens_without_the_web_editor() {
        let bench = bench();
        let good = bench.folder.path().join("Hợp đồng mẫu.pdf");
        let bad = bench.folder.path().join("Hỏng.PDF");
        std::fs::write(&good, bench.app.with_tab(|_| office_pdf::Document::blank().unwrap().file().to_vec()).unwrap()).unwrap();
        std::fs::write(&bad, b"not a pdf").unwrap();
        bench.app.open_paths(vec![good]);
        assert_eq!(bench.app.editor().get_title(), "Hợp đồng mẫu.pdf");
        assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
        assert!(bench.launched.borrow().is_empty());
        assert!(bench.core.load_content(&Scope::Drafts, &current(&bench)).unwrap().is_some());
        bench.app.open_paths(vec![bad.clone()]);
        assert_eq!(bench.launched.borrow().last().unwrap(), &format!("import:{}", bad.display()), "a file the native reader refuses goes to the web editor");
    }

    #[test]
    fn a_file_put_away_is_saved_and_its_tab_closes() {
        let bench = bench();
        let id = current(&bench);
        bench.write("A1", "trước khi xoá");
        let name = id.clone();
        bench.app.put_away(&id, move |app| {
            app.core.update_meta(&Scope::Drafts, &name, MetaPatch { deleted_at: Some(Some(5.0)), ..MetaPatch::default() }).unwrap();
        });
        assert!(open_ids(&bench).is_empty());
        let text = String::from_utf8(bench.core.load_content(&Scope::Drafts, &id).unwrap().unwrap()).unwrap();
        assert!(text.contains("trước khi xoá"));
        assert_eq!(bench.core.list_files(&Scope::Drafts).unwrap()[0].deleted_at, Some(5.0));
    }

    #[test]
    fn an_open_draft_follows_its_copy_into_the_account() {
        let bench = bench();
        let old = current(&bench);
        bench.write("A1", "sau khi chép");
        let meta = bench.core.list_files(&Scope::Drafts).unwrap().remove(0);
        let copies = drafts::copy_into(&bench.core, &account(), vec![meta]).unwrap();
        let new = copies[0].1.id.clone();
        bench.app.follow_copies(copies, &account());
        assert_eq!((current(&bench), open_ids(&bench)), (new.clone(), vec![new.clone()]));
        bench.act(Act::Save, "");
        assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
        let stored = |scope: &Scope, id: &str| String::from_utf8(bench.core.load_content(scope, id).unwrap().unwrap()).unwrap().contains("sau khi chép");
        assert!(stored(&account(), &new));
        assert!(!stored(&Scope::Drafts, &old), "the copy on the device stays as it was");
    }

    #[test]
    fn a_document_of_a_signed_out_account_is_not_handed_over() {
        let bench = bench();
        bench.app.with_tab(|tab| tab.scope = account());
        bench.act(Act::Full, "");
        bench.app.editor().invoke_answer(true);
        assert!(bench.launched.borrow().is_empty());
        assert!(bench.app.editor().get_open());
    }

    #[test]
    fn a_name_being_typed_belongs_to_the_document_it_was_typed_for() {
        let bench = bench();
        let first = current(&bench);
        bench.app.editor().set_typed_title("Tên mới.xlsx".into());
        bench.app.request(vec!["new:sheet".to_owned()]);
        assert_ne!(current(&bench), first);
        assert_eq!(bench.app.with_tab_of(&first, |tab| tab.meta.name.clone()).unwrap(), "Tên mới.xlsx");
        assert_ne!(bench.app.editor().get_title(), "Tên mới.xlsx");
    }

    #[test]
    fn a_broken_job_does_not_hold_the_window() {
        let bench = bench();
        bench.app.editor().set_busy("Đang xử lý".into());
        bench.app.with_tab(|tab| tab.saving = true);
        assert!(!bench.app.may_close());
        bench.app.free_desk();
        bench.write("A1", "x");
        bench.act(Act::Save, "");
        assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
        assert!(bench.app.may_close());
    }
}
