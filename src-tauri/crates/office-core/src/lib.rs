mod auth;
mod codec;
mod engine;
mod error;
mod firestore;
mod http;
mod json_shape;
mod listen;
mod messages;
mod model;
mod originals;
mod pairing;
mod remote;
mod store;
mod wire;

#[cfg(test)]
mod engine_tests;

pub use error::{CoreError, Result};
pub use model::{
    now_ms, valid_id, CoreEvent, FileKind, FileMeta, ImportManifest, ImportProgress, ImportedFile, ImportedPending, MetaPatch, Scope, ScopeImport, Session, SignIn, SignInEvent, SyncState,
    SyncStatus, VersionInfo, WebChore, WebSession,
};
pub use originals::Original;

use auth::Auth;
use codec::{parse_versions, Packed, Record};
use engine::{Engine, Held, Observer, Signal};
use firestore::Cloud;
use pairing::Pairing;
use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::JoinHandle;
use std::time::Duration;
use store::{versions_json, Store};
use tokio::sync::{mpsc, oneshot};

const LARGE_FILE_BYTES: f64 = 1_000_000.0;
const LEASE_RETRY: Duration = Duration::from_millis(250);

type Listener = Arc<dyn Fn(CoreEvent) + Send + Sync>;
pub(crate) type SharedStore = Arc<Mutex<Store>>;

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn get_json(url: &str) -> Result<serde_json::Value> {
    http::block_on(async { http::send(http::client()?.get(url)).await })
}

#[derive(Clone)]
pub struct FirebaseConfig {
    pub api_key: String,
    pub project_id: String,
}

#[derive(Clone)]
pub struct Endpoints {
    pub identity: String,
    pub token: String,
    pub firestore: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            identity: "https://identitytoolkit.googleapis.com".to_owned(),
            token: "https://securetoken.googleapis.com".to_owned(),
            firestore: "https://firestore.googleapis.com".to_owned(),
        }
    }
}

#[derive(Clone)]
pub struct CoreConfig {
    pub data_dir: PathBuf,
    pub firebase: FirebaseConfig,
    pub endpoints: Endpoints,
}

#[derive(Default)]
struct Events {
    listeners: Mutex<(u64, HashMap<u64, Listener>)>,
}

impl Events {
    fn emit(&self, event: &CoreEvent) {
        let listeners: Vec<Listener> = lock(&self.listeners).1.values().cloned().collect();
        for listener in listeners {
            listener(event.clone());
        }
    }
}

pub struct Subscription {
    id: u64,
    events: Weak<Events>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(events) = self.events.upgrade() {
            lock(&events.listeners).1.remove(&self.id);
        }
    }
}

struct Running {
    signals: mpsc::UnboundedSender<Signal>,
    stop: oneshot::Sender<()>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
struct InEditor {
    active: Option<String>,
    open: Vec<String>,
}

struct Inner {
    config: CoreConfig,
    store: SharedStore,
    auth: Arc<Auth>,
    events: Arc<Events>,
    status: Arc<Mutex<SyncStatus>>,
    running: Mutex<Option<Running>>,
    in_editor: Mutex<InEditor>,
    held: Held,
    sign_in: Mutex<Option<oneshot::Sender<()>>>,
}

#[derive(Clone)]
pub struct Core(Arc<Inner>);

struct EngineObserver {
    scope: Scope,
    events: Arc<Events>,
    status: Arc<Mutex<SyncStatus>>,
}

impl Observer for EngineObserver {
    fn files_changed(&self) {
        self.events.emit(&CoreEvent::FilesChanged(self.scope.clone()));
    }

    fn status_changed(&self, status: SyncStatus) {
        let changed = std::mem::replace(&mut *lock(&self.status), status.clone()) != status;
        if changed {
            self.events.emit(&CoreEvent::SyncStatus(status));
        }
    }
}

fn create_private_dir(path: &Path) -> Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}

fn connecting() -> SyncStatus {
    SyncStatus { state: SyncState::Connecting, pending: 0, message: None }
}

async fn take_lease(path: &Path) -> Result<File> {
    let file = OpenOptions::new().create(true).write(true).truncate(false).open(path)?;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) => tokio::time::sleep(LEASE_RETRY).await,
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
    }
}

impl Core {
    pub fn open(config: CoreConfig) -> Result<Core> {
        create_private_dir(&config.data_dir)?;
        let store = Store::open(&config.data_dir.join("library.db"))?;
        let auth = Auth::open(&config)?;
        Ok(Core(Arc::new(Inner {
            config,
            store: Arc::new(Mutex::new(store)),
            auth: Arc::new(auth),
            events: Arc::default(),
            status: Arc::new(Mutex::new(connecting())),
            running: Mutex::default(),
            in_editor: Mutex::default(),
            held: Held::default(),
            sign_in: Mutex::default(),
        })))
    }

    pub fn subscribe(&self, listener: impl Fn(CoreEvent) + Send + Sync + 'static) -> Subscription {
        let mut listeners = lock(&self.0.events.listeners);
        listeners.0 += 1;
        let id = listeners.0;
        listeners.1.insert(id, Arc::new(listener));
        Subscription { id, events: Arc::downgrade(&self.0.events) }
    }

    fn store(&self) -> MutexGuard<'_, Store> {
        lock(&self.0.store)
    }

    fn signal(&self, signal: Signal) {
        if let Some(running) = lock(&self.0.running).as_ref() {
            let _ = running.signals.send(signal);
        }
    }

    fn changed(&self, scope: &Scope, id: &str) -> Result<()> {
        self.0.events.emit(&CoreEvent::FilesChanged(scope.clone()));
        if *scope == self.active_scope() && scope.is_account() {
            let large = self.store().list_files(scope)?.iter().any(|file| file.id == id && file.size > LARGE_FILE_BYTES);
            self.signal(Signal::Changed { large });
        }
        Ok(())
    }

    pub fn is_ready(&self) -> Result<bool> {
        self.store().is_ready()
    }

    pub fn active_scope(&self) -> Scope {
        self.session().map_or(Scope::Drafts, |session| Scope::Account(session.uid))
    }

    pub fn list_files(&self, scope: &Scope) -> Result<Vec<FileMeta>> {
        self.store().list_files(scope)
    }

    pub fn load_content(&self, scope: &Scope, id: &str) -> Result<Option<Vec<u8>>> {
        let content = self.store().load_content(scope, id)?;
        content.map(|content| content.unpack()).transpose()
    }

    pub fn save_file(&self, scope: &Scope, meta: FileMeta, content: Option<&[u8]>) -> Result<()> {
        meta.validate()?;
        let id = meta.id.clone();
        let content = content.map(Packed::from_json).transpose()?;
        self.store().save_file(scope, meta, content)?;
        self.changed(scope, &id)
    }

    pub fn replace_file(&self, scope: &Scope, meta: FileMeta, content: Option<&[u8]>, versions: &[u8]) -> Result<()> {
        meta.validate()?;
        let record = Record { id: meta.id.clone(), content: content.map(Packed::from_json).transpose()?, versions: parse_versions(versions, &meta.id)?, meta: Some(meta) };
        self.store().replace_file(scope, &record)?;
        self.changed(scope, &record.id)
    }

    pub fn update_meta(&self, scope: &Scope, id: &str, patch: MetaPatch) -> Result<Option<FileMeta>> {
        let local_only = patch.only_opens();
        let updated = self.store().update_meta(scope, id, patch)?;
        if local_only {
            self.0.events.emit(&CoreEvent::FilesChanged(scope.clone()));
        } else if updated.is_some() {
            self.changed(scope, id)?;
        }
        Ok(updated)
    }

    pub fn duplicate_file(&self, scope: &Scope, id: &str, new_id: &str, name: &str) -> Result<Option<FileMeta>> {
        let copy = self.store().duplicate_file(scope, id, new_id, name)?;
        if copy.is_some() {
            self.changed(scope, new_id)?;
        }
        Ok(copy)
    }

    pub fn remove_file(&self, scope: &Scope, id: &str) -> Result<()> {
        self.store().remove_file(scope, id)?;
        self.changed(scope, id)
    }

    pub fn list_versions(&self, scope: &Scope, file_id: &str) -> Result<Vec<u8>> {
        let versions = self.store().versions(scope, file_id)?;
        versions_json(&versions, file_id)
    }

    pub fn version_infos(&self, scope: &Scope, file_id: &str) -> Result<Vec<VersionInfo>> {
        self.store().version_infos(scope, file_id)
    }

    pub fn version_content(&self, scope: &Scope, file_id: &str, version_id: &str) -> Result<Option<Vec<u8>>> {
        let content = self.store().version_content(scope, file_id, version_id)?;
        content.map(|content| content.unpack()).transpose()
    }

    pub fn save_version(&self, scope: &Scope, file_id: &str, content: &[u8], label: Option<&str>) -> Result<VersionInfo> {
        let content = Packed::from_json(content)?;
        let version = self.store().save_version(scope, file_id, content, label)?;
        self.changed(scope, file_id)?;
        Ok(version)
    }

    pub fn restore_version(&self, scope: &Scope, file_id: &str, version_id: &str) -> Result<Option<Vec<u8>>> {
        let Some(content) = self.store().restore_version(scope, file_id, version_id)? else {
            return Ok(None);
        };
        self.changed(scope, file_id)?;
        content.unpack().map(Some)
    }

    pub fn delete_version(&self, scope: &Scope, file_id: &str, version_id: &str) -> Result<()> {
        self.store().delete_version(scope, file_id, version_id)?;
        self.changed(scope, file_id)
    }

    pub fn begin_import(&self, scope: &Scope) -> Result<ImportProgress> {
        self.store().begin_import(scope)
    }

    pub fn discard_import(&self, scope: &Scope) -> Result<()> {
        self.store().discard_import(scope)
    }

    pub fn import_file(&self, scope: &Scope, file: ImportedFile) -> Result<()> {
        self.store().import_file(scope, file)
    }

    pub fn finish_import(&self, scope: &Scope, manifest: &ImportManifest) -> Result<()> {
        self.store().finish_import(scope, manifest)?;
        self.0.events.emit(&CoreEvent::FilesChanged(scope.clone()));
        self.signal(Signal::SyncNow);
        Ok(())
    }

    pub fn complete_import(&self, imports: &[ScopeImport]) -> Result<()> {
        self.store().complete_import(imports)?;
        for import in imports {
            self.0.events.emit(&CoreEvent::FilesChanged(import.scope.clone()));
        }
        self.signal(Signal::SyncNow);
        Ok(())
    }

    pub fn mark_ready(&self) -> Result<()> {
        self.store().mark_ready()?;
        self.signal(Signal::SyncNow);
        Ok(())
    }

    pub fn push_web_chore(&self, chore: &WebChore) -> Result<()> {
        self.store().push_chore(chore)
    }

    pub fn web_chores(&self) -> Result<Vec<(i64, WebChore)>> {
        self.store().chores()
    }

    pub fn finish_web_chore(&self, id: i64) -> Result<()> {
        self.store().finish_chore(id)
    }

    pub fn save_original(&self, id: &str, name: &str, bytes: &[u8]) -> Result<()> {
        self.store().save_original(id, name, bytes)
    }

    pub fn original(&self, id: &str) -> Result<Option<Original>> {
        self.store().original(id)
    }

    pub fn copy_original(&self, from: &str, to: &str) -> Result<()> {
        self.store().copy_original(from, to)
    }

    pub fn remove_original(&self, id: &str) -> Result<()> {
        self.store().remove_original(id)
    }

    pub fn session(&self) -> Option<Session> {
        self.0.auth.session()
    }

    pub fn begin_sign_in(&self) -> Result<SignIn> {
        self.cancel_sign_in();
        let pairing = Pairing::new()?;
        let invitation = pairing.invitation();
        let (cancel, cancelled) = oneshot::channel();
        *lock(&self.0.sign_in) = Some(cancel);
        let core = self.clone();
        std::thread::Builder::new().name("office-sign-in".to_owned()).spawn(move || core.finish_sign_in(pairing, cancelled))?;
        Ok(invitation)
    }

    fn finish_sign_in(&self, pairing: Pairing, cancelled: oneshot::Receiver<()>) {
        let outcome = http::block_on(async {
            tokio::select! {
                biased;
                _ = cancelled => Ok(None),
                session = async {
                    let client = http::client()?;
                    let token = pairing.wait_for_token(&client, &self.0.config).await?;
                    self.0.auth.exchange_google_token(&client, &token).await
                } => session.map(Some),
            }
        });
        match outcome {
            Ok(None) => {}
            Ok(Some(session)) => {
                self.session_changed(Some(session.clone()));
                self.0.events.emit(&CoreEvent::SignIn(SignInEvent::Completed(session)));
            }
            Err(error) => self.0.events.emit(&CoreEvent::SignIn(SignInEvent::Failed(error.code().to_owned()))),
        }
    }

    pub fn cancel_sign_in(&self) {
        lock(&self.0.sign_in).take();
    }

    fn session_changed(&self, session: Option<Session>) {
        let was_running = lock(&self.0.running).is_some();
        self.stop_engine();
        self.0.events.emit(&CoreEvent::SessionChanged(session));
        if was_running {
            if let Err(error) = self.start_engine() {
                self.0.events.emit(&CoreEvent::SyncStatus(SyncStatus { state: SyncState::Error, pending: 0, message: Some(messages::describe(&error).to_owned()) }));
            }
        }
    }

    pub fn adopt_session(&self, refresh_token: &str) -> Result<Session> {
        let previous = self.session();
        let session = http::block_on(async { self.0.auth.adopt(&http::client()?, refresh_token).await })?;
        if previous.as_ref() != Some(&session) {
            self.session_changed(Some(session.clone()));
        }
        Ok(session)
    }

    pub fn web_session(&self) -> Option<WebSession> {
        self.0.auth.web_session()
    }

    pub fn sign_out(&self) -> Result<()> {
        self.cancel_sign_in();
        let was_running = self.stop_engine();
        self.0.auth.clear()?;
        self.0.events.emit(&CoreEvent::SessionChanged(None));
        if was_running {
            self.start_engine()?;
        }
        Ok(())
    }

    pub fn start_engine(&self) -> Result<()> {
        let mut running = lock(&self.0.running);
        if running.is_some() {
            return Ok(());
        }
        let (signals, received) = mpsc::unbounded_channel();
        let (stop, stopped) = oneshot::channel();
        let inner = Arc::clone(&self.0);
        let account = self.session().map(|session| session.uid);
        let thread = std::thread::Builder::new().name("office-sync".to_owned()).spawn(move || {
            let ended = http::block_on(async {
                tokio::select! {
                    biased;
                    _ = stopped => Ok(()),
                    ended = inner.sync(account, received) => ended,
                }
            });
            if let Err(error) = ended {
                let status = SyncStatus { state: SyncState::Error, pending: 0, message: Some(messages::describe(&error).to_owned()) };
                *lock(&inner.status) = status.clone();
                inner.events.emit(&CoreEvent::SyncStatus(status));
            }
        })?;
        *running = Some(Running { signals, stop, thread });
        Ok(())
    }

    pub fn stop_engine(&self) -> bool {
        let Some(running) = lock(&self.0.running).take() else {
            return false;
        };
        let _ = running.stop.send(());
        if running.thread.thread().id() != std::thread::current().id() {
            let _ = running.thread.join();
        }
        *lock(&self.0.status) = connecting();
        true
    }

    pub fn sync_status(&self) -> SyncStatus {
        lock(&self.0.status).clone()
    }

    pub fn sync_now(&self) {
        self.signal(Signal::SyncNow);
    }

    fn update_held(&self, change: impl FnOnce(&mut InEditor)) {
        let mut in_editor = lock(&self.0.in_editor);
        change(&mut in_editor);
        let next: HashSet<String> = in_editor.open.iter().chain(&in_editor.active).cloned().collect();
        let changed = std::mem::replace(&mut *lock(&self.0.held), next.clone()) != next;
        drop(in_editor);
        if changed {
            self.signal(Signal::HeldChanged);
        }
    }

    pub fn set_active_file(&self, id: Option<&str>) {
        self.update_held(|in_editor| in_editor.active = id.map(str::to_owned));
    }

    pub fn set_open_files(&self, ids: &[String]) {
        self.update_held(|in_editor| in_editor.open = ids.to_vec());
    }
}

impl Inner {
    async fn sync(&self, account: Option<String>, mut signals: mpsc::UnboundedReceiver<Signal>) -> Result<()> {
        let _lease = take_lease(&self.config.data_dir.join("engine.lock")).await?;
        let Some(uid) = account else {
            return std::future::pending().await;
        };
        let scope = Scope::Account(uid.clone());
        while !lock(&self.store).may_sync(&scope)? {
            if signals.recv().await.is_none() {
                return Ok(());
            }
        }
        let cloud = Cloud { http: http::client()?, auth: Arc::clone(&self.auth), store: Arc::clone(&self.store), config: self.config.clone(), uid };
        let observer = EngineObserver { scope: scope.clone(), events: Arc::clone(&self.events), status: Arc::clone(&self.status) };
        Engine::new(scope, Arc::clone(&self.store), cloud, observer, Arc::clone(&self.held)).run(signals).await;
        Ok(())
    }
}
