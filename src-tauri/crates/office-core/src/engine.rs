use crate::error::{CoreError, Result};
use crate::messages::{describe, is_offline, unreadable, CONFLICT_KEPT, WAITING_FOR_CLOSE};
use crate::model::{Scope, SyncState, SyncStatus};
use crate::remote::{Change, Fetched, RemoteWorkspace, Written};
use crate::store::{Attempt, Pending, Remote, RemoteFile, Store};
use crate::{lock, SharedStore};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, Notify};
use tokio::time::Instant;

const DELAY: Duration = Duration::from_millis(1500);
const LARGE_DELAY: Duration = Duration::from_secs(15);
const QUIET_FAILURES: u32 = 3;
const QUIET_WINDOW: Duration = Duration::from_secs(45);
const QUOTA_RETRY: Duration = Duration::from_secs(5 * 60);
const FIRST_RETRY: Duration = Duration::from_secs(2);
const LONGEST_RETRY: Duration = Duration::from_secs(60);
const UNREADABLE_RETRY: Duration = Duration::from_secs(5 * 60);
const LONGEST_UNREADABLE_RETRY: Duration = Duration::from_secs(60 * 60);
const LISTENER_GRACE: Duration = Duration::from_secs(10);
const UNHEARD_INTERVAL: Duration = Duration::from_secs(5 * 60);
const TIDY_INTERVAL: Duration = Duration::from_secs(5 * 60);
const UPLOAD_ROUNDS: usize = 5;
const PERMANENT: [&str; 3] = ["cloud/payload-too-large", "cloud/invalid-data", "permission-denied"];
const BLOCKING: [&str; 2] = ["cloud/payload-too-large", "cloud/invalid-data"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Signal {
    Changed { large: bool },
    HeldChanged,
    SyncNow,
}

pub(crate) type Held = Arc<Mutex<HashSet<String>>>;

pub(crate) trait Observer {
    fn files_changed(&self);
    fn status_changed(&self, status: SyncStatus);
}

struct Unreadable {
    revision: String,
    failures: u32,
    retry_at: Instant,
    message: String,
}

pub(crate) fn jitter(limit: Duration) -> Duration {
    limit.mul_f64(f64::from(chrono::Utc::now().timestamp_subsec_millis() % 100) / 100.0)
}

fn backoff(failures: u32) -> Duration {
    LONGEST_RETRY.min(FIRST_RETRY * 2u32.pow(failures.saturating_sub(1).min(5))) + jitter(Duration::from_secs(1))
}

pub(crate) struct Engine<R, O> {
    scope: Scope,
    store: SharedStore,
    remote: R,
    observer: O,
    held: Held,
    listener_current: Cell<bool>,
    listener_moved: Notify,
    heard: Notify,
    next_pass: Cell<Option<Instant>>,
    deferred: RefCell<HashSet<String>>,
    unreadable: RefCell<HashMap<String, Unreadable>>,
    conflict_kept: Cell<bool>,
    failures: Cell<u32>,
    first_failure: Cell<Option<Instant>>,
    last_tidy: Cell<Option<Instant>>,
    state: Cell<SyncState>,
}

struct Round {
    failed: HashSet<String>,
    last_error: Option<CoreError>,
}

impl<R: RemoteWorkspace, O: Observer> Engine<R, O> {
    pub fn new(scope: Scope, store: SharedStore, remote: R, observer: O, held: Held) -> Self {
        Self {
            scope,
            store,
            remote,
            observer,
            held,
            listener_current: Cell::new(false),
            listener_moved: Notify::new(),
            heard: Notify::new(),
            next_pass: Cell::new(None),
            deferred: RefCell::default(),
            unreadable: RefCell::default(),
            conflict_kept: Cell::new(false),
            failures: Cell::new(0),
            first_failure: Cell::new(None),
            last_tidy: Cell::new(None),
            state: Cell::new(SyncState::Connecting),
        }
    }

    pub async fn run(&self, signals: mpsc::UnboundedReceiver<Signal>) {
        self.schedule(Duration::ZERO);
        tokio::select! {
            () = self.keep_listening() => {}
            () = self.keep_syncing(signals) => {}
        }
    }

    fn schedule(&self, delay: Duration) {
        self.next_pass.set(Some(Instant::now() + delay));
    }

    fn holds(&self, id: &str) -> bool {
        lock(&self.held).contains(id)
    }

    fn set_status(&self, state: SyncState, message: Option<String>) {
        let pending = lock(&self.store).pending_count(&self.scope).unwrap_or_default();
        self.state.set(state);
        self.observer.status_changed(SyncStatus { state, pending, message });
    }

    fn fail(&self, error: &CoreError) {
        let failures = self.failures.get() + 1;
        self.failures.set(failures);
        let first = self.first_failure.get().unwrap_or_else(Instant::now);
        self.first_failure.set(Some(first));
        let quota = error.is(&["resource-exhausted"]);
        let visible = quota || error.is(&PERMANENT) || failures >= QUIET_FAILURES || first.elapsed() >= QUIET_WINDOW;
        match (visible, is_offline(error)) {
            (false, _) => self.set_status(SyncState::Syncing, None),
            (true, true) => self.set_status(SyncState::Offline, Some(describe(error).to_owned())),
            (true, false) => self.set_status(SyncState::Error, Some(describe(error).to_owned())),
        }
        self.schedule(if quota { QUOTA_RETRY } else { backoff(failures) });
    }

    fn hear(&self, change: Change) -> Result<()> {
        match change {
            Change::Files(files) => {
                lock(&self.store).see_remote(&self.scope, &files)?;
                if self.listener_current.get() {
                    self.schedule(DELAY);
                }
            }
            Change::Reset => {
                self.listener_current.set(false);
                lock(&self.store).forget_remote(&self.scope)?;
            }
            Change::Current => {
                self.listener_current.set(true);
                self.schedule(Duration::ZERO);
                self.listener_moved.notify_waiters();
            }
        }
        self.heard.notify_one();
        Ok(())
    }

    async fn keep_listening(&self) {
        let mut failures = 0;
        loop {
            let ended = self.remote.listen(&|change| self.hear(change)).await;
            let was_current = self.listener_current.replace(false);
            failures = if was_current { 1 } else { failures + 1 };
            if was_current && ended.is_err() {
                self.schedule(FIRST_RETRY);
                self.heard.notify_one();
            }
            tokio::time::sleep(backoff(failures)).await;
        }
    }

    fn receive(&self, signal: Signal) {
        match signal {
            Signal::Changed { large } => {
                self.set_status(if self.state.get() == SyncState::Offline { SyncState::Offline } else { SyncState::Syncing }, None);
                self.schedule(if large { LARGE_DELAY } else { DELAY });
            }
            Signal::HeldChanged => {
                self.deferred.borrow_mut().retain(|id| self.holds(id));
                self.schedule(Duration::ZERO);
            }
            Signal::SyncNow => {
                self.unreadable.borrow_mut().clear();
                self.schedule(Duration::ZERO);
            }
        }
    }

    async fn keep_syncing(&self, mut signals: mpsc::UnboundedReceiver<Signal>) {
        loop {
            let due = self.next_pass.get().unwrap_or_else(|| Instant::now() + UNHEARD_INTERVAL);
            tokio::select! {
                biased;
                signal = signals.recv() => match signal {
                    Some(signal) => self.receive(signal),
                    None => return,
                },
                () = self.heard.notified() => {}
                () = tokio::time::sleep_until(due) => {
                    let scheduled = self.next_pass.take().is_some();
                    if scheduled || !self.listener_current.get() {
                        self.pass().await;
                    }
                }
            }
        }
    }

    pub(crate) async fn pass(&self) {
        self.set_status(SyncState::Syncing, None);
        if let Err(error) = self.try_pass().await {
            self.fail(&error);
        }
    }

    async fn manifests(&self) -> Result<Vec<RemoteFile>> {
        if !self.listener_current.get() {
            let moved = self.listener_moved.notified();
            let _ = tokio::time::timeout(LISTENER_GRACE, moved).await;
        }
        if self.listener_current.get() {
            return lock(&self.store).remote_files(&self.scope);
        }
        self.remote.list().await
    }

    async fn try_pass(&self) -> Result<()> {
        lock(&self.store).queue_unsynced(&self.scope)?;
        let manifests = self.manifests().await?;
        let present: HashSet<&str> = manifests.iter().map(|file| file.id.as_str()).collect();
        self.unreadable.borrow_mut().retain(|id, _| present.contains(id.as_str()));
        let mut round = Round { failed: HashSet::new(), last_error: None };
        for file in &manifests {
            self.pull(file, &mut round).await?;
        }
        for _ in 0..UPLOAD_ROUNDS {
            let pending = lock(&self.store).pending(&self.scope)?;
            let mut uploaded = false;
            for entry in &pending {
                uploaded |= self.push(entry, &mut round).await?;
            }
            if !uploaded {
                break;
            }
        }
        self.finish(round)?;
        if self.last_tidy.get().is_none_or(|last| last.elapsed() >= TIDY_INTERVAL) {
            self.last_tidy.set(Some(Instant::now()));
            let _ = self.remote.tidy().await;
        }
        Ok(())
    }

    fn needs_read(&self, file: &RemoteFile) -> Result<bool> {
        let mut store = lock(&self.store);
        if store.base(&self.scope, &file.id)?.as_deref() == Some(&file.revision) {
            return Ok(false);
        }
        match store.own_attempt(&self.scope, &file.id, &file.revision)? {
            Some(attempt) => {
                store.adopt_own_commit(&self.scope, &file.id, &attempt)?;
                self.deferred.borrow_mut().remove(&file.id);
                Ok(false)
            }
            None => Ok(true),
        }
    }

    async fn pull(&self, file: &RemoteFile, round: &mut Round) -> Result<()> {
        let needs_read = self.needs_read(file)?;
        let held = needs_read && self.holds(&file.id);
        if held {
            self.deferred.borrow_mut().insert(file.id.clone());
        }
        if held || !needs_read {
            self.unreadable.borrow_mut().remove(&file.id);
            return Ok(());
        }
        let skipped = self.unreadable.borrow().get(&file.id).is_some_and(|entry| entry.revision == file.revision && Instant::now() < entry.retry_at);
        if skipped {
            round.failed.insert(file.id.clone());
            return Ok(());
        }
        match self.remote.read(&file.id).await {
            Ok(fetched) => {
                self.unreadable.borrow_mut().remove(&file.id);
                fetched.map_or(Ok(()), |fetched| self.adopt(&file.id, fetched))
            }
            Err(error) => {
                round.failed.insert(file.id.clone());
                if error.is(&["cloud/invalid-data"]) {
                    self.postpone(file);
                } else {
                    round.last_error = Some(error);
                }
                Ok(())
            }
        }
    }

    fn postpone(&self, file: &RemoteFile) {
        let mut unreadable_files = self.unreadable.borrow_mut();
        let failures = unreadable_files.get(&file.id).filter(|entry| entry.revision == file.revision).map_or(1, |entry| entry.failures + 1);
        let delay = LONGEST_UNREADABLE_RETRY.min(UNREADABLE_RETRY * 2u32.pow((failures - 1).min(5)));
        let entry = Unreadable { revision: file.revision.clone(), failures, retry_at: Instant::now() + delay, message: unreadable(file.name.as_deref()) };
        unreadable_files.insert(file.id.clone(), entry);
    }

    fn see(&self, id: &str, fetched: &Fetched) -> Result<()> {
        let name = fetched.record.meta.as_ref().map(|meta| meta.name.clone());
        lock(&self.store).see_remote(&self.scope, &[RemoteFile { id: id.to_owned(), revision: fetched.revision.clone(), name, changed: fetched.changed }])
    }

    fn adopt(&self, id: &str, fetched: Fetched) -> Result<()> {
        self.see(id, &fetched)?;
        if lock(&self.store).has_pending(&self.scope, id)? {
            return self.resolve(id, Some(fetched));
        }
        let adopted = self.unless_held(id, |store| store.adopt_remote(&self.scope, &fetched.revision, &fetched.record))?;
        if adopted {
            self.observer.files_changed();
        }
        Ok(())
    }

    fn unless_held(&self, id: &str, change: impl FnOnce(&mut Store) -> Result<bool>) -> Result<bool> {
        let mut store = lock(&self.store);
        if self.holds(id) {
            self.deferred.borrow_mut().insert(id.to_owned());
            return Ok(false);
        }
        change(&mut store)
    }

    fn resolve(&self, id: &str, current: Option<Fetched>) -> Result<()> {
        let Some((pending, mine)) = lock(&self.store).queued_record(&self.scope, id)? else {
            return Ok(());
        };
        if let Some(fetched) = &current {
            if pending.base.as_deref() == Some(&fetched.revision) {
                return Ok(());
            }
            if mine.same_as(&fetched.record).unwrap_or(false) {
                lock(&self.store).accept_same(&self.scope, &pending, &fetched.revision)?;
                return Ok(());
            }
        }
        let remote = current.as_ref().map_or(Remote::Missing, |fetched| Remote::Found { revision: &fetched.revision, record: &fetched.record });
        let kept = self.unless_held(id, |store| store.keep_both(&self.scope, &pending, mine, remote))?;
        if kept {
            self.conflict_kept.set(true);
            self.observer.files_changed();
        }
        Ok(())
    }

    async fn push(&self, entry: &Pending, round: &mut Round) -> Result<bool> {
        let waiting = self.holds(&entry.id) && self.deferred.borrow().contains(&entry.id);
        if waiting || entry.blocked.is_some() || round.failed.contains(&entry.id) {
            return Ok(false);
        }
        let Some((record, attempt)) = lock(&self.store).prepare_upload(&self.scope, entry)? else {
            return Ok(false);
        };
        let name = record.meta.as_ref().map(|meta| meta.name.clone());
        let written = self.remote.write(&record, entry.base.as_deref(), &attempt.revision).await;
        drop(record);
        match written {
            Ok(Written::Committed(changed)) => {
                let file = RemoteFile { id: entry.id.clone(), revision: attempt.revision.clone(), name, changed };
                lock(&self.store).see_remote(&self.scope, &[file])?;
                self.adopt_own(&entry.id, &attempt)?;
            }
            Ok(Written::Conflict(current)) => self.settle(&entry.id, current)?,
            Err(error) => {
                round.failed.insert(entry.id.clone());
                if error.is(&BLOCKING) {
                    lock(&self.store).block(&self.scope, &entry.id, entry.generation, describe(&error))?;
                } else {
                    round.last_error = Some(error);
                }
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn settle(&self, id: &str, current: Option<Fetched>) -> Result<()> {
        if let Some(fetched) = &current {
            self.see(id, fetched)?;
            let own = lock(&self.store).own_attempt(&self.scope, id, &fetched.revision)?;
            if let Some(attempt) = own {
                return self.adopt_own(id, &attempt);
            }
        }
        if self.holds(id) {
            self.deferred.borrow_mut().insert(id.to_owned());
            return Ok(());
        }
        self.resolve(id, current)
    }

    fn adopt_own(&self, id: &str, attempt: &Attempt) -> Result<()> {
        self.deferred.borrow_mut().remove(id);
        lock(&self.store).adopt_own_commit(&self.scope, id, attempt)
    }

    fn finish(&self, round: Round) -> Result<()> {
        if let Some(error) = round.last_error {
            self.fail(&error);
            return Ok(());
        }
        self.failures.set(0);
        self.first_failure.set(None);
        let pending = lock(&self.store).pending(&self.scope)?;
        let deferred = self.deferred.borrow();
        let unreadable_files = self.unreadable.borrow();
        let waits = |id: &str| self.holds(id) && deferred.contains(id);
        let waiting = deferred.iter().any(|id| waits(id));
        let blocked = pending.iter().find_map(|entry| entry.blocked.clone());
        let skipped = unreadable_files.values().next().map(|entry| entry.message.clone());
        let failed = blocked.is_some() || skipped.is_some() || waiting;
        let calm = || self.conflict_kept.get().then(|| CONFLICT_KEPT.to_owned());
        let message = blocked.or(skipped).or_else(|| waiting.then(|| WAITING_FOR_CLOSE.to_owned())).or_else(calm);
        let state = match (failed, pending.is_empty()) {
            (true, _) => SyncState::Error,
            (false, false) => SyncState::Syncing,
            (false, true) => SyncState::Synced,
        };
        self.set_status(state, message);
        let actionable = pending.iter().any(|entry| !waits(&entry.id) && !unreadable_files.contains_key(&entry.id) && entry.blocked.is_none());
        let retry = unreadable_files.values().map(|entry| entry.retry_at).min();
        if self.next_pass.get().is_none() {
            self.next_pass.set(if actionable { Some(Instant::now() + DELAY) } else { retry });
        }
        Ok(())
    }
}
