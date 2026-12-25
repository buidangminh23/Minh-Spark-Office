use super::*;
use crate::codec::tests::{meta, record, slide};
use crate::model::ImportedPending;

fn store() -> (tempfile::TempDir, Store) {
    let folder = tempfile::tempdir().unwrap();
    let store = Store::open(&folder.path().join("library.db")).unwrap();
    (folder, store)
}

fn account() -> Scope {
    Scope::Account("u1".into())
}

fn packed(text: &str) -> Packed {
    Packed::from_json(slide(text).as_bytes()).unwrap()
}

#[test]
fn drafts_and_accounts_never_mix() {
    let (_folder, mut store) = store();
    store.save_file(&Scope::Drafts, meta("a", "Nháp"), Some(packed("draft"))).unwrap();
    store.save_file(&account(), meta("a", "Tài khoản"), Some(packed("cloud"))).unwrap();
    assert_eq!(store.list_files(&Scope::Drafts).unwrap()[0].name, "Nháp");
    assert!(store.load_content(&account(), "a").unwrap().unwrap() == packed("cloud"));
    store.remove_file(&account(), "a").unwrap();
    assert!(store.load_content(&Scope::Drafts, "a").unwrap().is_some());
    assert!(store.pending(&Scope::Drafts).unwrap().is_empty());
    assert!(store.pending(&account()).unwrap()[0].deleted);
}

#[test]
fn saving_a_draft_keeps_its_star_and_its_place_in_the_trash() {
    let (_folder, mut store) = store();
    store.save_file(&Scope::Drafts, meta("a", "A"), Some(packed("one"))).unwrap();
    store.update_meta(&Scope::Drafts, "a", MetaPatch { starred: Some(true), deleted_at: Some(Some(5.0)), ..Default::default() }).unwrap();
    store.save_file(&Scope::Drafts, meta("a", "A"), Some(packed("two"))).unwrap();
    let saved = &store.list_files(&Scope::Drafts).unwrap()[0];
    assert!(saved.starred && saved.deleted_at == Some(5.0));
}

#[test]
fn an_editor_save_keeps_the_star_and_an_open_queues_nothing() {
    let (_folder, mut store) = store();
    let scope = account();
    store.replace_file(&scope, &record("a", "one")).unwrap();
    store.adopt_own_commit(&scope, "a", &Attempt { generation: store.pending(&scope).unwrap()[0].generation, revision: new_uuid() }).unwrap();
    store.update_meta(&scope, "a", MetaPatch { opened_at: Some(99.0), ..Default::default() }).unwrap();
    assert_eq!(store.pending_count(&scope).unwrap(), 0);
    store.update_meta(&scope, "a", MetaPatch { starred: Some(true), ..Default::default() }).unwrap();
    store.save_file(&scope, meta("a", "Mới"), Some(packed("two"))).unwrap();
    let saved = &store.list_files(&scope).unwrap()[0];
    assert!(saved.starred && saved.opened_at == 99.0 && saved.name == "Mới");
    assert_eq!(store.versions(&scope, "a").unwrap().len(), 1);
}

#[test]
fn history_keeps_the_newest_thirty_and_restores() {
    let (_folder, mut store) = store();
    store.save_file(&Scope::Drafts, meta("a", "A"), Some(packed("now"))).unwrap();
    for index in 0..35 {
        store.save_version(&Scope::Drafts, "a", packed(&index.to_string()), Some(&index.to_string())).unwrap();
    }
    let versions = store.versions(&Scope::Drafts, "a").unwrap();
    assert_eq!((versions.len(), versions[0].label.as_str(), versions[29].label.as_str()), (30, "34", "5"));
    assert!(store.restore_version(&Scope::Drafts, "a", &versions[29].id).unwrap().unwrap() == packed("5"));
    assert!(store.load_content(&Scope::Drafts, "a").unwrap().unwrap() == packed("5"));
    assert!(store.save_version(&Scope::Drafts, "gone", packed("x"), None).is_err());
    let parsed = parse_versions(&versions_json(&versions, "a").unwrap(), "a").unwrap();
    assert_eq!(parsed.len(), 30);
}

fn imported<'a>(id: &str, content: &'a [u8], pending: Option<ImportedPending>) -> ImportedFile<'a> {
    ImportedFile { id: id.into(), meta: Some(meta(id, id)), content: Some(content), versions: b"[]", base_revision: Some("base".into()), pending }
}

#[test]
fn an_import_is_invisible_until_every_listed_file_arrived() {
    let (_folder, mut store) = store();
    let (scope, content) = (account(), slide("old"));
    store.import_file(&scope, imported("a", content.as_bytes(), None)).unwrap();
    store.import_file(&scope, imported("a", content.as_bytes(), Some(ImportedPending { base_revision: None, deleted: false, attempt: None }))).unwrap();
    let removed = ImportedFile { id: "b".into(), meta: None, content: None, versions: b"[]", base_revision: Some("r".into()), pending: Some(ImportedPending { base_revision: Some(None), deleted: true, attempt: None }) };
    store.import_file(&scope, removed).unwrap();
    assert!(store.list_files(&scope).unwrap().is_empty() && store.pending(&scope).unwrap().is_empty());
    let incomplete = ImportManifest { file_ids: vec!["a".into(), "c".into()], deleted_ids: vec!["b".into()] };
    assert_eq!(store.finish_import(&scope, &incomplete).unwrap_err().code(), "import/incomplete");
    store.finish_import(&scope, &ImportManifest { file_ids: vec!["a".into()], deleted_ids: vec!["b".into()] }).unwrap();
    assert_eq!(store.list_files(&scope).unwrap().len(), 1);
    assert!(store.load_content(&scope, "a").unwrap().unwrap() == packed("old"));
    let pending = store.pending(&scope).unwrap();
    assert_eq!((pending[0].base.as_deref(), pending[1].base.as_deref(), pending[1].deleted), (Some("base"), None, true));
    assert_eq!(store.import_file(&scope, imported("d", content.as_bytes(), None)).unwrap_err().code(), "import/finished");
    assert!(store.begin_import(&scope).unwrap().finished);
}

#[test]
fn a_copy_has_its_own_identity_and_no_history() {
    let (_folder, mut store) = store();
    store.replace_file(&Scope::Drafts, &record("a", "one")).unwrap();
    let copy = store.duplicate_file(&Scope::Drafts, "a", "b", "Bản sao").unwrap().unwrap();
    assert_eq!((copy.id.as_str(), copy.name.as_str()), ("b", "Bản sao"));
    assert!(store.load_content(&Scope::Drafts, "b").unwrap() == store.load_content(&Scope::Drafts, "a").unwrap());
    assert!(store.versions(&Scope::Drafts, "b").unwrap().is_empty());
    assert!(store.duplicate_file(&Scope::Drafts, "a", "b", "x").is_err());
}

#[test]
fn web_chores_wait_until_they_are_done() {
    let (_folder, mut store) = store();
    store.push_chore(&WebChore::CopySource { from: "a".into(), to: "b".into() }).unwrap();
    let chores = store.chores().unwrap();
    assert_eq!(chores[0].1, WebChore::CopySource { from: "a".into(), to: "b".into() });
    store.finish_chore(chores[0].0).unwrap();
    assert!(store.chores().unwrap().is_empty());
}

fn whole(scope: Scope, id: &str) -> ScopeImport {
    ScopeImport { scope, manifest: ImportManifest { file_ids: vec![id.into()], deleted_ids: Vec::new() } }
}

#[test]
fn one_incomplete_scope_publishes_nothing() {
    let (_folder, mut store) = store();
    let content = slide("old");
    store.import_file(&Scope::Drafts, ImportedFile { base_revision: None, ..imported("a", content.as_bytes(), None) }).unwrap();
    store.import_file(&account(), imported("b", content.as_bytes(), None)).unwrap();
    let failure = store.complete_import(&[whole(Scope::Drafts, "a"), whole(account(), "missing")]).unwrap_err();
    assert_eq!(failure.code(), "import/incomplete");
    assert!(store.list_files(&Scope::Drafts).unwrap().is_empty() && !store.is_ready().unwrap());
    store.complete_import(&[whole(Scope::Drafts, "a"), whole(account(), "b")]).unwrap();
    assert_eq!((store.list_files(&Scope::Drafts).unwrap().len(), store.list_files(&account()).unwrap().len()), (1, 1));
    assert!(store.is_ready().unwrap());
}

#[test]
fn a_cut_off_import_starts_again_from_nothing() {
    let (_folder, mut store) = store();
    let content = slide("old");
    store.import_file(&account(), imported("stale", content.as_bytes(), Some(ImportedPending { base_revision: None, deleted: false, attempt: None }))).unwrap();
    store.discard_import(&account()).unwrap();
    store.import_file(&account(), imported("a", content.as_bytes(), None)).unwrap();
    store.complete_import(&[whole(account(), "a")]).unwrap();
    assert!(store.pending(&account()).unwrap().is_empty());
    assert_eq!(store.list_files(&account()).unwrap()[0].id, "a");
}

#[test]
fn an_upload_from_before_the_import_is_still_ours() {
    let (_folder, mut store) = store();
    let content = slide("newer");
    let pending = ImportedPending { attempt: Some("sent-before".into()), ..ImportedPending::default() };
    store.import_file(&account(), imported("a", content.as_bytes(), Some(pending))).unwrap();
    store.complete_import(&[whole(account(), "a")]).unwrap();
    let attempt = store.own_attempt(&account(), "a", "sent-before").unwrap().unwrap();
    store.adopt_own_commit(&account(), "a", &attempt).unwrap();
    let waiting = store.pending(&account()).unwrap();
    assert_eq!((waiting.len(), waiting[0].base.as_deref()), (1, Some("sent-before")));
}

#[test]
fn an_original_follows_its_file() {
    let folder = tempfile::tempdir().unwrap();
    let mut store = Store::open(&folder.path().join("library.db")).unwrap();
    store.save_original("a", "Hợp đồng.docx", b"PK").unwrap();
    store.push_chore(&WebChore::CopySource { from: "a".into(), to: "b".into() }).unwrap();
    store.push_chore(&WebChore::RemoveSource { id: "a".into() }).unwrap();
    assert!(store.original("a").unwrap().is_none());
    let copied = store.original("b").unwrap().unwrap();
    assert_eq!((copied.name.as_str(), copied.bytes.as_slice()), ("Hợp đồng.docx", b"PK".as_slice()));
    store.remove_original("b").unwrap();
    assert!(store.original("b").unwrap().is_none());
}
