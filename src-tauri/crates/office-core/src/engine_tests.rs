use crate::codec::tests::{meta, record, slide};
use crate::codec::{encode_record, Packed, Record};
use crate::engine::{Engine, Held, Observer, Signal};
use crate::error::{CoreError, Result};
use crate::lock;
use crate::messages::{CONFLICT_KEPT, WAITING_FOR_CLOSE};
use crate::model::{FileMeta, MetaPatch, Scope, SyncState, SyncStatus};
use crate::remote::{Change, Fetched, RemoteWorkspace, Written};
use crate::store::{RemoteFile, Store};
use crate::SharedStore;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;

#[derive(Default)]
struct Server {
    files: RefCell<BTreeMap<String, (String, Record, i64)>>,
    clock: Cell<i64>,
    reads: Cell<usize>,
    writes: Cell<usize>,
    listens: Cell<usize>,
    lists: Cell<usize>,
    listen_blocked: Cell<bool>,
    stale_list: RefCell<Option<Vec<RemoteFile>>>,
    read_errors: RefCell<HashMap<String, CoreError>>,
    write_errors: RefCell<HashMap<String, CoreError>>,
    list_error: RefCell<Option<CoreError>>,
    lose_reply: Cell<bool>,
    during_write: RefCell<Option<Box<dyn FnOnce()>>>,
    during_read: RefCell<Option<Box<dyn FnOnce()>>>,
    heard: tokio::sync::Notify,
}

impl Server {
    fn put(&self, record: Record, revision: &str) {
        self.clock.set(self.clock.get() + 1);
        self.files.borrow_mut().insert(record.id.clone(), (revision.to_owned(), record, self.clock.get()));
        self.heard.notify_waiters();
    }

    fn text(&self, id: &str) -> String {
        let files = self.files.borrow();
        String::from_utf8(files[id].1.content.as_ref().unwrap().unpack().unwrap()).unwrap()
    }

    fn revision(&self, id: &str) -> String {
        self.files.borrow()[id].0.clone()
    }

    fn snapshot(&self) -> Vec<RemoteFile> {
        let files = self.files.borrow();
        files.iter().map(|(id, (revision, record, changed))| RemoteFile { id: id.clone(), revision: revision.clone(), name: record.meta.as_ref().map(|meta| meta.name.clone()), changed: *changed }).collect()
    }
}

#[derive(Clone)]
struct Fake(Rc<Server>);

impl RemoteWorkspace for Fake {
    async fn list(&self) -> Result<Vec<RemoteFile>> {
        self.0.lists.set(self.0.lists.get() + 1);
        if let Some(files) = self.0.stale_list.borrow_mut().take() {
            return Ok(files);
        }
        self.0.list_error.borrow().clone().map_or_else(|| Ok(self.0.snapshot()), Err)
    }

    async fn read(&self, id: &str) -> Result<Option<Fetched>> {
        self.0.reads.set(self.0.reads.get() + 1);
        if let Some(action) = self.0.during_read.take() {
            action();
        }
        if let Some(error) = self.0.read_errors.borrow().get(id) {
            return Err(error.clone());
        }
        Ok(self.0.files.borrow().get(id).map(|(revision, record, changed)| Fetched { revision: revision.clone(), record: record.clone(), changed: *changed }))
    }

    async fn write(&self, record: &Record, base: Option<&str>, revision: &str) -> Result<Written> {
        encode_record(record)?;
        if let Some(action) = self.0.during_write.take() {
            action();
        }
        if let Some(error) = self.0.write_errors.borrow().get(&record.id) {
            return Err(error.clone());
        }
        let current = self.0.files.borrow().get(&record.id).map(|file| file.0.clone());
        if current.as_deref() != Some(revision) {
            if current.as_deref() != base {
                return Ok(Written::Conflict(self.read(&record.id).await?));
            }
            self.0.writes.set(self.0.writes.get() + 1);
            self.0.put(record.clone(), revision);
        }
        if self.0.lose_reply.take() {
            return Err(CoreError::new("unavailable", "reply lost"));
        }
        Ok(Written::Committed(self.0.clock.get()))
    }

    async fn listen(&self, on_change: &dyn Fn(Change) -> Result<()>) -> Result<()> {
        self.0.listens.set(self.0.listens.get() + 1);
        if self.0.listens.get() == 1 || self.0.listen_blocked.get() {
            return Err(CoreError::new("unavailable", "dropped"));
        }
        on_change(Change::Files(self.0.snapshot()))?;
        on_change(Change::Current)?;
        loop {
            self.0.heard.notified().await;
            on_change(Change::Files(self.0.snapshot()))?;
        }
    }

    async fn tidy(&self) -> Result<()> {
        Ok(())
    }
}

#[derive(Clone, Default)]
struct Seen(Rc<RefCell<Vec<SyncStatus>>>);

impl Observer for Seen {
    fn files_changed(&self) {}

    fn status_changed(&self, status: SyncStatus) {
        self.0.borrow_mut().push(status);
    }
}

struct Device {
    _folder: Rc<tempfile::TempDir>,
    store: SharedStore,
    held: Held,
    seen: Seen,
    engine: Engine<Fake, Seen>,
    server: Rc<Server>,
}

fn scope() -> Scope {
    Scope::Account("u1".into())
}

impl Device {
    fn new(server: &Rc<Server>) -> Self {
        Self::on(server, Rc::new(tempfile::tempdir().unwrap()))
    }

    fn on(server: &Rc<Server>, folder: Rc<tempfile::TempDir>) -> Self {
        let store: SharedStore = Arc::new(Mutex::new(Store::open(&folder.path().join("library.db")).unwrap()));
        let (held, seen) = (Held::default(), Seen::default());
        let engine = Engine::new(scope(), store.clone(), Fake(server.clone()), seen.clone(), held.clone());
        Self { _folder: folder, store, held, seen, engine, server: server.clone() }
    }

    fn reopened(self) -> Self {
        let (server, folder) = (self.server.clone(), self._folder.clone());
        drop(self);
        Self::on(&server, folder)
    }

    fn save(&self, id: &str, text: &str) {
        lock(&self.store).save_file(&scope(), meta(id, id), Some(Packed::from_json(slide(text).as_bytes()).unwrap())).unwrap();
    }

    fn files(&self) -> Vec<FileMeta> {
        lock(&self.store).list_files(&scope()).unwrap()
    }

    fn text(&self, id: &str) -> String {
        String::from_utf8(lock(&self.store).load_content(&scope(), id).unwrap().unwrap().unpack().unwrap()).unwrap()
    }

    fn pending(&self) -> usize {
        lock(&self.store).pending(&scope()).unwrap().len()
    }

    fn hold(&self, id: &str, held: bool) {
        if held {
            lock(&self.held).insert(id.to_owned());
        } else {
            lock(&self.held).remove(id);
        }
    }

    fn last(&self) -> SyncStatus {
        self.seen.0.borrow().last().cloned().unwrap()
    }

    fn copy(&self) -> FileMeta {
        self.files().into_iter().find(|file| file.name.contains("(bản xung đột ")).expect("a conflict copy")
    }
}

#[tokio::test(start_paused = true)]
async fn two_devices_exchange_content_history_trash_and_deletion() {
    let server = Rc::new(Server::default());
    let (first, second) = (Device::new(&server), Device::new(&server));
    lock(&first.store).replace_file(&scope(), &record("a", "one")).unwrap();
    first.engine.pass().await;
    second.engine.pass().await;
    assert_eq!(second.text("a"), slide("one"));
    assert_eq!(lock(&second.store).versions(&scope(), "a").unwrap()[0].id, "v_1");
    lock(&second.store).update_meta(&scope(), "a", MetaPatch { deleted_at: Some(Some(9.0)), ..Default::default() }).unwrap();
    second.engine.pass().await;
    first.engine.pass().await;
    assert_eq!(first.files()[0].deleted_at, Some(9.0));
    lock(&first.store).remove_file(&scope(), "a").unwrap();
    first.engine.pass().await;
    second.engine.pass().await;
    assert!(second.files().is_empty() && second.pending() == 0);
    assert_eq!(second.last().state, SyncState::Synced);
}

#[tokio::test(start_paused = true)]
async fn offline_changes_survive_a_restart() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    *server.list_error.borrow_mut() = Some(CoreError::new("unavailable", "offline"));
    device.save("a", "offline");
    device.engine.pass().await;
    let device = device.reopened();
    server.list_error.borrow_mut().take();
    device.engine.pass().await;
    assert_eq!((server.text("a"), device.pending()), (slide("offline"), 0));
}

#[tokio::test(start_paused = true)]
async fn concurrent_edits_keep_both_sides() {
    let server = Rc::new(Server::default());
    let (first, second) = (Device::new(&server), Device::new(&server));
    first.save("a", "base");
    first.engine.pass().await;
    second.engine.pass().await;
    first.save("a", "mine");
    second.save("a", "theirs");
    second.engine.pass().await;
    first.engine.pass().await;
    assert_eq!(first.text("a"), slide("theirs"));
    let copy = first.copy();
    assert_eq!((first.text(&copy.id), server.text(&copy.id)), (slide("mine"), slide("mine")));
    assert_eq!(first.last().message.as_deref(), Some(CONFLICT_KEPT));
    second.engine.pass().await;
    assert_eq!(second.files().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn equal_edits_on_two_devices_make_no_copy() {
    let server = Rc::new(Server::default());
    let (first, second) = (Device::new(&server), Device::new(&server));
    first.save("a", "same");
    second.save("a", "same");
    first.engine.pass().await;
    second.engine.pass().await;
    assert_eq!((second.files().len(), second.pending(), server.writes.get()), (1, 0, 1));
}

#[tokio::test(start_paused = true)]
async fn an_edit_made_during_the_upload_is_sent_on_top_of_it() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "one");
    let store = device.store.clone();
    *server.during_write.borrow_mut() = Some(Box::new(move || {
        lock(&store).save_file(&scope(), meta("a", "a"), Some(Packed::from_json(slide("two").as_bytes()).unwrap())).unwrap();
    }));
    device.engine.pass().await;
    assert_eq!((server.text("a"), server.writes.get(), device.pending(), device.files().len()), (slide("two"), 2, 0, 1));
}

#[tokio::test(start_paused = true)]
async fn an_edit_made_during_a_download_is_never_overwritten() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "one");
    device.engine.pass().await;
    server.put(record("a", "remote"), &crate::model::new_uuid());
    let store = device.store.clone();
    *server.during_read.borrow_mut() = Some(Box::new(move || {
        lock(&store).save_file(&scope(), meta("a", "a"), Some(Packed::from_json(slide("typed").as_bytes()).unwrap())).unwrap();
    }));
    device.engine.pass().await;
    assert_eq!((device.text("a"), device.text(&device.copy().id)), (slide("remote"), slide("typed")));
}

#[tokio::test(start_paused = true)]
async fn deleting_offline_does_not_remove_a_newer_edit() {
    let server = Rc::new(Server::default());
    let (first, second) = (Device::new(&server), Device::new(&server));
    first.save("a", "base");
    first.engine.pass().await;
    second.engine.pass().await;
    lock(&first.store).remove_file(&scope(), "a").unwrap();
    second.save("a", "edited");
    second.engine.pass().await;
    first.engine.pass().await;
    assert_eq!((first.text("a"), first.files().len(), first.pending()), (slide("edited"), 1, 0));
}

#[tokio::test(start_paused = true)]
async fn a_remote_deletion_keeps_the_local_edit_as_its_own_file() {
    let server = Rc::new(Server::default());
    let (first, second) = (Device::new(&server), Device::new(&server));
    first.save("a", "base");
    first.engine.pass().await;
    second.engine.pass().await;
    lock(&second.store).remove_file(&scope(), "a").unwrap();
    second.engine.pass().await;
    first.save("a", "edited");
    first.engine.pass().await;
    assert_eq!((first.files().len(), first.text(&first.copy().id)), (1, slide("edited")));
}

#[tokio::test(start_paused = true)]
async fn an_open_file_waits_until_it_is_closed() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "one");
    device.engine.pass().await;
    device.hold("a", true);
    server.put(record("a", "remote"), &crate::model::new_uuid());
    server.put(record("b", "other"), &crate::model::new_uuid());
    device.engine.pass().await;
    assert_eq!((device.text("a"), device.text("b")), (slide("one"), slide("other")));
    device.save("a", "typed");
    device.engine.pass().await;
    assert_eq!((server.text("a"), device.last().message.as_deref()), (slide("remote"), Some(WAITING_FOR_CLOSE)));
    device.hold("a", false);
    device.engine.pass().await;
    assert_eq!((device.text("a"), device.text(&device.copy().id)), (slide("remote"), slide("typed")));
}

#[tokio::test(start_paused = true)]
async fn an_open_file_still_uploads_its_own_edits_and_stars() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.hold("a", true);
    device.save("a", "one");
    device.engine.pass().await;
    lock(&device.store).update_meta(&scope(), "a", MetaPatch { starred: Some(true), ..Default::default() }).unwrap();
    device.engine.pass().await;
    device.save("a", "two");
    device.engine.pass().await;
    assert_eq!((server.text("a"), device.files().len(), device.pending()), (slide("two"), 1, 0));
    assert!(server.files.borrow()["a"].1.meta.as_ref().unwrap().starred);
}

#[tokio::test(start_paused = true)]
async fn a_lost_reply_is_recognised_as_our_own_save() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "one");
    server.lose_reply.set(true);
    device.engine.pass().await;
    assert_eq!(device.pending(), 1);
    device.save("a", "two");
    let device = device.reopened();
    device.engine.pass().await;
    assert_eq!((server.text("a"), device.files().len(), device.pending()), (slide("two"), 1, 0));
}

#[tokio::test(start_paused = true)]
async fn one_refused_file_does_not_hold_back_the_others() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("big", "x");
    device.save("ok", "y");
    server.write_errors.borrow_mut().insert("big".into(), CoreError::new("cloud/payload-too-large", "test"));
    device.engine.pass().await;
    let status = device.last();
    assert_eq!((server.text("ok"), status.state, status.pending), (slide("y"), SyncState::Error, 1));
    assert!(status.message.unwrap().contains("512 MiB"));
    server.write_errors.borrow_mut().clear();
    device.engine.pass().await;
    assert_eq!(device.pending(), 1);
    device.save("big", "smaller");
    device.engine.pass().await;
    assert_eq!((device.pending(), device.last().state), (0, SyncState::Synced));
}

#[tokio::test(start_paused = true)]
async fn a_refused_permission_is_tried_again() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "x");
    server.write_errors.borrow_mut().insert("a".into(), CoreError::new("permission-denied", "test"));
    device.engine.pass().await;
    assert_eq!(device.last().state, SyncState::Error);
    server.write_errors.borrow_mut().clear();
    device.engine.pass().await;
    assert_eq!((device.pending(), device.last().state), (0, SyncState::Synced));
}

#[tokio::test(start_paused = true)]
async fn an_unreadable_cloud_file_is_named_and_not_downloaded_every_time() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    server.put(record("bad", "x"), &crate::model::new_uuid());
    server.put(record("good", "y"), &crate::model::new_uuid());
    server.read_errors.borrow_mut().insert("bad".into(), CoreError::invalid_data("test"));
    device.engine.pass().await;
    device.engine.pass().await;
    assert_eq!((device.text("good"), server.reads.get()), (slide("y"), 2));
    assert!(device.last().message.unwrap().contains("tài liệu “Tệp”"));
    tokio::time::advance(Duration::from_secs(301)).await;
    server.read_errors.borrow_mut().clear();
    device.engine.pass().await;
    assert_eq!((device.text("bad"), device.last().state), (slide("x"), SyncState::Synced));
}

#[tokio::test(start_paused = true)]
async fn one_network_failure_stays_quiet_and_three_are_shown() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    *server.list_error.borrow_mut() = Some(CoreError::new("unavailable", "test"));
    device.engine.pass().await;
    assert_eq!(device.last().state, SyncState::Syncing);
    device.engine.pass().await;
    device.engine.pass().await;
    assert_eq!(device.last().state, SyncState::Offline);
}

#[tokio::test(start_paused = true)]
async fn the_running_engine_reopens_its_listener_and_syncs_both_ways() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    let (signals, received) = mpsc::unbounded_channel();
    let script = async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        assert!(server.listens.get() > 1);
        *server.list_error.borrow_mut() = Some(CoreError::new("internal", "the mirror should be used"));
        server.put(record("a", "remote"), &crate::model::new_uuid());
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(device.text("a"), slide("remote"));
        device.save("a", "typed");
        signals.send(Signal::Changed { large: false }).unwrap();
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(server.text("a"), slide("typed"));
        let reads = server.reads.get();
        tokio::time::sleep(Duration::from_secs(600)).await;
        assert_eq!((server.reads.get(), device.last().state), (reads, SyncState::Synced));
        assert!(!server.revision("a").is_empty());
    };
    tokio::select! {
        () = device.engine.run(received) => panic!("the engine stopped"),
        () = script => {}
    }
}

#[tokio::test(start_paused = true)]
async fn a_late_view_of_the_cloud_does_not_turn_our_own_save_into_a_conflict() {
    let server = Rc::new(Server::default());
    let device = Device::new(&server);
    device.save("a", "one");
    device.engine.pass().await;
    let before = server.snapshot();
    device.hold("a", true);
    device.save("a", "two");
    server.lose_reply.set(true);
    device.engine.pass().await;
    device.save("a", "three");
    *server.stale_list.borrow_mut() = Some(before);
    device.engine.pass().await;
    assert_eq!((server.text("a"), device.files().len(), device.pending()), (slide("three"), 1, 0));
    assert_eq!(device.last().state, SyncState::Synced);
}

#[tokio::test(start_paused = true)]
async fn a_blocked_listener_does_not_list_the_cloud_every_minute() {
    let server = Rc::new(Server::default());
    server.listen_blocked.set(true);
    let device = Device::new(&server);
    server.put(record("a", "remote"), &crate::model::new_uuid());
    let (_signals, received) = mpsc::unbounded_channel();
    tokio::select! {
        () = device.engine.run(received) => panic!("the engine stopped"),
        () = tokio::time::sleep(Duration::from_secs(1000)) => {}
    }
    assert_eq!((device.text("a"), device.last().state), (slide("remote"), SyncState::Synced));
    assert!((3..=4).contains(&server.lists.get()), "{} lists", server.lists.get());
}
