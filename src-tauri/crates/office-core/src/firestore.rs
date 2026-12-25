use crate::auth::Auth;
use crate::codec::{encode_record, Assembly, Encoded, Manifest, Record};
use crate::error::{CoreError, Result};
use crate::http::{send, with_json};
use crate::model::{now_ms, valid_id, FileMeta, Scope};
use crate::remote::{Change, Fetched, RemoteWorkspace, Written};
use crate::store::{Orphan, RemoteFile};
use crate::wire::{from_fields, micros, to_fields};
use crate::{lock, CoreConfig, SharedStore};
use futures_util::{stream, StreamExt, TryStreamExt};
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

const LIST_PAGE: usize = 300;
const UPLOAD_BATCH_CHUNKS: usize = 6;
const DELETE_BATCH_CHUNKS: usize = 400;
const PARALLEL_UPLOADS: usize = 2;
const PARALLEL_READS: usize = 4;
const ATTEMPTS: u32 = 4;
const RETRY: Duration = Duration::from_millis(400);
const TIDY_REVISIONS: usize = 3;
const RACED: [&str; 3] = ["aborted", "failed-precondition", "already-exists"];

pub(crate) struct Cloud {
    pub(crate) http: reqwest::Client,
    pub(crate) auth: Arc<Auth>,
    pub(crate) store: SharedStore,
    pub(crate) config: CoreConfig,
    pub(crate) uid: String,
}

struct Stored {
    manifest: Manifest,
    update_time: String,
}

fn revision_chunk(revision: &str, index: usize) -> String {
    format!("{revision}_{index}")
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn chunk_fields(revision: &str, index: usize, data: String) -> Value {
    json!({ "revision": { "stringValue": revision }, "index": { "integerValue": index.to_string() }, "data": { "stringValue": data } })
}

fn chunk_text(document: Value, index: usize, revision: &str) -> Result<String> {
    let Value::Object(mut fields) = from_fields(document.get("fields").cloned().unwrap_or(Value::Null))? else {
        return Err(CoreError::invalid_data("chunk"));
    };
    let expected = fields.len() == 3 && fields.get("index") == Some(&json!(index)) && fields.get("revision") == Some(&json!(revision));
    match fields.remove("data") {
        Some(Value::String(data)) if expected => Ok(data),
        _ => Err(CoreError::invalid_data("chunk")),
    }
}

fn manifest_fields(encoded: &Encoded, revision: &str, meta: Option<&FileMeta>) -> Result<Value> {
    let body = json!({
        "schema": encoded.schema(), "revision": revision, "deleted": meta.is_none(), "meta": meta, "chunkCount": encoded.chunk_count(),
        "encoding": "gzip-base64", "compressedBytes": encoded.compressed.len(), "uncompressedBytes": encoded.uncompressed_bytes, "sha256": encoded.sha256
    });
    body.as_object().map(to_fields).ok_or_else(|| CoreError::invalid_data("manifest"))
}

fn percent_encoded(text: &str) -> String {
    text.bytes().map(|byte| if byte.is_ascii_alphanumeric() { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

fn remote_file(document: &Value) -> Result<RemoteFile> {
    let find = |pointer: &str| document.pointer(pointer).and_then(Value::as_str).map(str::to_owned);
    Ok(RemoteFile {
        id: text(document, "name").rsplit('/').next().unwrap_or_default().to_owned(),
        revision: find("/fields/revision/stringValue").ok_or_else(|| CoreError::invalid_data("manifest revision"))?,
        name: find("/fields/meta/mapValue/fields/name/stringValue"),
        changed: micros(&text(document, "updateTime")),
    })
}

async fn pause(attempt: u32) {
    tokio::time::sleep(RETRY * attempt + crate::engine::jitter(RETRY)).await;
}

impl Cloud {
    fn scope(&self) -> Scope {
        Scope::Account(self.uid.clone())
    }

    pub(crate) fn database(&self) -> String {
        format!("projects/{}/databases/(default)", self.config.firebase.project_id)
    }

    pub(crate) fn owner(&self) -> String {
        format!("{}/documents/users/{}", self.database(), self.uid)
    }

    fn file(&self, id: &str) -> String {
        format!("{}/files/{id}", self.owner())
    }

    fn chunk(&self, id: &str, chunk: &str) -> String {
        format!("{}/chunks/{chunk}", self.file(id))
    }

    async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value> {
        let url = format!("{}/v1/{path}", self.config.endpoints.firestore);
        let mut renewed = false;
        loop {
            let token = self.auth.id_token(&self.http, &self.uid).await?;
            let request = self.http.request(method.clone(), &url).bearer_auth(token);
            let request = if let Some(body) = body { with_json(request, body)? } else { request };
            match send(request).await {
                Err(error) if error.is(&["unauthenticated"]) && !renewed => {
                    renewed = true;
                    self.auth.distrust_id_token();
                }
                result => return result,
            }
        }
    }

    async fn get(&self, path: &str) -> Result<Option<Value>> {
        match self.call(Method::GET, path, None).await {
            Ok(document) => Ok(Some(document)),
            Err(error) if error.is(&["not-found"]) => Ok(None),
            Err(error) => Err(error),
        }
    }

    async fn commit(&self, writes: Vec<Value>) -> Result<i64> {
        let reply = self.call(Method::POST, &format!("{}/documents:commit", self.database()), Some(&json!({ "writes": writes }))).await?;
        Ok(micros(&text(&reply, "commitTime")))
    }

    async fn manifest(&self, id: &str) -> Result<Option<Stored>> {
        if !valid_id(id) {
            return Err(CoreError::invalid_data("file identifier"));
        }
        let Some(mut document) = self.get(&self.file(id)).await? else {
            return Ok(None);
        };
        let update_time = text(&document, "updateTime");
        Ok(Some(Stored { manifest: Manifest::parse(from_fields(document["fields"].take())?, id)?, update_time }))
    }

    async fn read_once(&self, id: &str) -> Result<Option<Fetched>> {
        let Some(Stored { manifest, update_time }) = self.manifest(id).await? else {
            return Ok(None);
        };
        let Some(meta) = manifest.meta else {
            return Ok(Some(Fetched { revision: manifest.revision, record: Record::deleted(id), changed: micros(&update_time) }));
        };
        let mut assembly = Assembly::new(manifest.compressed_bytes);
        let revision = manifest.revision.as_str();
        let mut chunks = stream::iter(0..manifest.chunk_count)
            .map(|index| async move {
                let name = if manifest.schema == 1 { index.to_string() } else { revision_chunk(revision, index) };
                let document = self.get(&self.chunk(id, &name)).await?.ok_or_else(|| CoreError::new("aborted", "chunk replaced"))?;
                let current = document.pointer("/fields/revision/stringValue").and_then(Value::as_str);
                if current != Some(revision) {
                    return Err(CoreError::new("aborted", "chunk replaced"));
                }
                chunk_text(document, index, revision)
            })
            .buffered(PARALLEL_READS);
        while let Some(chunk) = chunks.try_next().await? {
            assembly.push(&chunk)?;
        }
        drop(chunks);
        let record = assembly.decode(manifest.uncompressed_bytes, &manifest.sha256, meta)?;
        Ok(Some(Fetched { revision: manifest.revision, record, changed: micros(&update_time) }))
    }

    async fn documents(&self, collection: &str, fields: &str) -> Result<Vec<Value>> {
        let mut documents = Vec::new();
        let mut page = String::new();
        loop {
            let mut reply = self.call(Method::GET, &format!("{collection}?pageSize={LIST_PAGE}&{fields}{page}"), None).await?;
            if let Some(Value::Array(found)) = reply.get_mut("documents").map(Value::take) {
                documents.extend(found);
            }
            match reply.get("nextPageToken").and_then(Value::as_str) {
                Some(token) if !token.is_empty() => page = format!("&pageToken={}", percent_encoded(token)),
                _ => return Ok(documents),
            }
        }
    }

    async fn staged_chunks(&self, id: &str, revision: &str) -> Result<HashSet<usize>> {
        let documents = self.documents(&format!("{}/chunks", self.file(id)), "mask.fieldPaths=index").await?;
        let index = |document: &Value| text(document, "name").rsplit('/').next()?.strip_prefix(revision)?.strip_prefix('_')?.parse().ok();
        Ok(documents.iter().filter_map(index).collect())
    }

    async fn stage(&self, id: &str, revision: &str, encoded: &Encoded) -> Result<()> {
        let (scope, count) = (self.scope(), encoded.chunk_count());
        let earlier = lock(&self.store).orphan(&scope, revision)?;
        let uploaded = match earlier {
            None => HashSet::new(),
            Some(orphan) if orphan.digest == encoded.sha256 && orphan.chunks == count => self.staged_chunks(id, revision).await?,
            Some(orphan) => {
                self.remove_chunks(id, revision, orphan.chunks).await?;
                HashSet::new()
            }
        };
        lock(&self.store).suspect_orphan(&scope, &Orphan { revision: revision.to_owned(), file_id: id.to_owned(), chunks: count, digest: encoded.sha256.clone() })?;
        let missing: Vec<usize> = (0..count).filter(|index| !uploaded.contains(index)).collect();
        self.upload_chunks(id, revision, encoded, &missing).await
    }

    async fn upload_chunks(&self, id: &str, revision: &str, encoded: &Encoded, missing: &[usize]) -> Result<()> {
        stream::iter(missing.chunks(UPLOAD_BATCH_CHUNKS))
            .map(|batch| async move {
                let writes = batch
                    .iter()
                    .map(|&index| json!({ "update": { "name": self.chunk(id, &revision_chunk(revision, index)), "fields": chunk_fields(revision, index, encoded.chunk(index)) } }))
                    .collect();
                self.commit(writes).await
            })
            .buffer_unordered(PARALLEL_UPLOADS)
            .try_for_each(|_| async { Ok(()) })
            .await
    }

    async fn remove_chunks(&self, id: &str, revision: &str, count: usize) -> Result<()> {
        let delete = |index: usize| json!({ "delete": self.chunk(id, &revision_chunk(revision, index)) });
        if count > 0 {
            self.commit(vec![delete(0)]).await?;
        }
        for start in (1..count).step_by(DELETE_BATCH_CHUNKS) {
            self.commit((start..count.min(start + DELETE_BATCH_CHUNKS)).map(delete).collect()).await?;
        }
        lock(&self.store).forget_orphan(&self.scope(), revision)
    }

    fn manifest_writes(&self, record: &Record, encoded: &Encoded, revision: &str, previous: Option<&Stored>) -> Result<Vec<Value>> {
        let old_chunks = previous.filter(|stored| stored.manifest.schema == 1).map_or(0, |stored| stored.manifest.chunk_count);
        let inline = if encoded.schema() == 1 { encoded.chunk_count() } else { 0 };
        let mut writes: Vec<Value> = (0..inline)
            .map(|index| json!({ "update": { "name": self.chunk(&record.id, &index.to_string()), "fields": chunk_fields(revision, index, encoded.chunk(index)) } }))
            .collect();
        writes.extend((inline..old_chunks).map(|index| json!({ "delete": self.chunk(&record.id, &index.to_string()) })));
        let precondition = previous.map_or_else(|| json!({ "exists": false }), |stored| json!({ "updateTime": stored.update_time }));
        writes.push(json!({
            "update": { "name": self.file(&record.id), "fields": manifest_fields(encoded, revision, record.meta.as_ref())? },
            "updateTransforms": [{ "fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME" }],
            "currentDocument": precondition
        }));
        Ok(writes)
    }

    async fn commit_manifest(&self, record: &Record, encoded: &Encoded, base: Option<&str>, revision: &str) -> Result<Option<i64>> {
        let staged = encoded.schema() == 2;
        for attempt in 1.. {
            let previous = self.manifest(&record.id).await?;
            let current = previous.as_ref().map(|stored| stored.manifest.revision.as_str());
            if current == Some(revision) {
                return Ok(previous.map(|stored| micros(&stored.update_time)));
            }
            if current != base {
                return Ok(None);
            }
            if staged && self.get(&format!("{}?mask.fieldPaths=revision", self.chunk(&record.id, &revision_chunk(revision, 0)))).await?.is_none() {
                return Err(CoreError::new("aborted", "staged chunks were removed"));
            }
            let replaced = previous.as_ref().map(|stored| &stored.manifest).filter(|manifest| manifest.schema == 2 && manifest.chunk_count > 0);
            if let Some(manifest) = replaced {
                lock(&self.store).suspect_orphan(&self.scope(), &Orphan { revision: manifest.revision.clone(), file_id: record.id.clone(), chunks: manifest.chunk_count, digest: String::new() })?;
            }
            match self.commit(self.manifest_writes(record, encoded, revision, previous.as_ref())?).await {
                Ok(changed) => {
                    lock(&self.store).forget_orphan(&self.scope(), revision)?;
                    if let Some(manifest) = replaced {
                        let _ = self.remove_chunks(&record.id, &manifest.revision, manifest.chunk_count).await;
                    }
                    return Ok(Some(changed));
                }
                Err(error) if error.is(&RACED) && attempt < ATTEMPTS => pause(attempt).await,
                Err(error) => return Err(error),
            }
        }
        unreachable!("the last attempt returns")
    }
}

impl RemoteWorkspace for Cloud {
    async fn list(&self) -> Result<Vec<RemoteFile>> {
        let documents = self.documents(&format!("{}/files", self.owner()), "mask.fieldPaths=revision&mask.fieldPaths=meta.name").await?;
        documents.iter().map(remote_file).collect()
    }

    async fn read(&self, id: &str) -> Result<Option<Fetched>> {
        for attempt in 1..ATTEMPTS {
            match self.read_once(id).await {
                Err(error) if error.is(&["aborted"]) => pause(attempt).await,
                result => return result,
            }
        }
        self.read_once(id).await
    }

    async fn write(&self, record: &Record, base: Option<&str>, revision: &str) -> Result<Written> {
        let encoded = encode_record(record)?;
        let staged = if encoded.schema() == 2 { encoded.chunk_count() } else { 0 };
        if staged > 0 {
            if let Some(stored) = self.manifest(&record.id).await?.filter(|stored| stored.manifest.revision == revision) {
                lock(&self.store).forget_orphan(&self.scope(), revision)?;
                return Ok(Written::Committed(micros(&stored.update_time)));
            }
            self.stage(&record.id, revision, &encoded).await?;
        }
        if let Some(changed) = self.commit_manifest(record, &encoded, base, revision).await? {
            return Ok(Written::Committed(changed));
        }
        drop(encoded);
        if staged > 0 {
            let _ = self.remove_chunks(&record.id, revision, staged).await;
        }
        Ok(Written::Conflict(self.read(&record.id).await?))
    }

    async fn listen(&self, on_change: &dyn Fn(Change) -> Result<()>) -> Result<()> {
        crate::listen::listen(self, on_change).await
    }

    async fn tidy(&self) -> Result<()> {
        let scope = self.scope();
        let orphans = lock(&self.store).orphans(&scope, now_ms(), TIDY_REVISIONS)?;
        for orphan in orphans {
            let in_use = match self.manifest(&orphan.file_id).await {
                Ok(stored) => stored.is_some_and(|stored| stored.manifest.revision == orphan.revision),
                Err(_) => {
                    lock(&self.store).orphan_failed(&scope, &orphan.revision)?;
                    continue;
                }
            };
            if in_use {
                lock(&self.store).forget_orphan(&scope, &orphan.revision)?;
            } else if self.remove_chunks(&orphan.file_id, &orphan.revision, orphan.chunks).await.is_err() {
                lock(&self.store).orphan_failed(&scope, &orphan.revision)?;
            }
        }
        Ok(())
    }
}
