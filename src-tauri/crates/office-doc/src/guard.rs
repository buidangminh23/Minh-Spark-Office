use crate::document::{Change, Document};
use crate::node::Node;
use serde_json::{json, Value as Json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

const LOCK_PREFIX: &str = "lock:";
const EVERYONE: &str = "everyone";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Guard {
    Open,
    Tracked,
    Comments,
    ReadOnly,
}

impl Guard {
    pub fn name(self) -> &'static str {
        match self {
            Self::Open => "",
            Self::Tracked => "tracked",
            Self::Comments => "comments",
            Self::ReadOnly => "readonly",
        }
    }
}

fn hash(password: &str) -> String {
    Sha256::digest(password.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn locked(blocks: &[Arc<Node>], found: &mut Vec<Arc<Node>>) {
    for node in blocks {
        if node.word("locked").is_some() {
            found.push(node.clone());
        }
        locked(node.children(), found);
    }
}

fn is_same(old: &Arc<Node>, new: &Arc<Node>) -> bool {
    const FREE: [&str; 4] = ["numberLabel", "numberSlot", "insertedBreak", "deletedBreak"];
    let own = |node: &Node| node.attrs.as_ref().map(|attrs| attrs.without(&FREE));
    Arc::ptr_eq(old, new) || (old.kind == new.kind && old.body == new.body && own(old) == own(new))
}

fn keeps_locked(old: &[Arc<Node>], new: &[Arc<Node>]) -> bool {
    let (mut before, mut after) = (Vec::new(), Vec::new());
    locked(old, &mut before);
    if before.is_empty() {
        return true;
    }
    locked(new, &mut after);
    before.len() == after.len() && before.iter().all(|old| after.iter().any(|new| is_same(old, new)))
}

impl Document {
    pub fn guard(&self) -> Guard {
        let page = self.page();
        if !page.has("protectHash") {
            return Guard::Open;
        }
        match page.text("protectMode").as_deref() {
            Some("tracked") => Guard::Tracked,
            Some("comments") => Guard::Comments,
            _ => Guard::ReadOnly,
        }
    }

    pub fn is_tracking_forced(&self) -> bool {
        self.guard() == Guard::Tracked || self.is_tracking_locked()
    }

    pub fn is_tracking_locked(&self) -> bool {
        self.page().text("trackLock").is_some_and(|lock| lock.starts_with(LOCK_PREFIX))
    }

    pub fn is_tracked_by_all(&self) -> bool {
        self.page().text("trackLock").as_deref() == Some(EVERYONE)
    }

    pub(crate) fn refuses(&self, old: &[Arc<Node>], changes: &[Change]) -> bool {
        if self.unguarded || changes.is_empty() {
            return false;
        }
        if matches!(self.guard(), Guard::ReadOnly | Guard::Comments) {
            return true;
        }
        let same = |pair: &(&Arc<Node>, &Arc<Node>)| Arc::ptr_eq(pair.0, pair.1);
        let head = old.iter().zip(&self.blocks).take_while(same).count();
        let most = old.len().min(self.blocks.len()) - head;
        let tail = old.iter().rev().zip(self.blocks.iter().rev()).take(most).take_while(same).count();
        let (old, new) = (&old[head..old.len() - tail], &self.blocks[head..self.blocks.len() - tail]);
        !keeps_locked(old, new)
    }

    fn put_settings(&mut self, settings: Json) {
        if let Json::Object(settings) = settings {
            let held = std::mem::replace(&mut self.unguarded, true);
            self.set_pages(&settings);
            self.unguarded = held;
            self.forget();
        }
    }

    pub fn protect(&mut self, guard: Guard, password: &str) {
        self.put_settings(json!({"protectHash": hash(password), "protectMode": guard.name()}));
    }

    pub fn unprotect(&mut self, password: &str) -> bool {
        let right = self.page().text("protectHash").is_some_and(|known| known == hash(password));
        if right {
            self.put_settings(json!({"protectHash": null, "protectMode": null}));
        }
        right
    }

    pub fn lock_tracking(&mut self, password: &str) {
        self.put_settings(json!({"trackLock": format!("{LOCK_PREFIX}{}", hash(password))}));
    }

    pub fn unlock_tracking(&mut self, password: &str) -> bool {
        let right = self.page().text("trackLock").is_some_and(|known| known.strip_prefix(LOCK_PREFIX) == Some(&hash(password)));
        if right {
            self.put_settings(json!({"trackLock": null}));
        }
        right
    }

    pub fn track_for_all(&mut self, on: bool) {
        self.put_settings(json!({"trackLock": on.then_some(EVERYONE)}));
    }

    pub fn locked_paragraphs(&self) -> usize {
        let mut found = Vec::new();
        locked(&self.blocks, &mut found);
        found.len()
    }
}
