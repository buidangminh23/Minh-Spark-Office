use crate::codec::{parse_versions, write_versions, Packed, Record, Version};
use crate::error::{CoreError, Result};
use crate::model::{local_time_label, new_uuid, now_ms, valid_id, FileKind, FileMeta, ImportManifest, ImportProgress, ImportedFile, MetaPatch, Scope, ScopeImport, VersionInfo, WebChore, MAX_VERSIONS};
use crate::originals::{self, Original};
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

const SCHEMA_VERSION: i64 = 1;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const PAGE_CACHE_KIB: i64 = 512;
const BEFORE_IMPORT: i64 = -1;
const IMPORTED_TABLES: [&str; 4] = ["files", "bases", "pending", "attempts"];
const ATTEMPT_LIMIT: i64 = 50;
const ORPHAN_LIMIT: i64 = 200;
const ORPHAN_MAX_ATTEMPTS: i64 = 20;
const ORPHAN_SAFE_AGE_MS: f64 = 60.0 * 60.0 * 1000.0;

const SCHEMA: &str = "
CREATE TABLE settings (key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID;
CREATE TABLE files (
    position INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
    created_at REAL NOT NULL, updated_at REAL NOT NULL, opened_at REAL NOT NULL, starred INTEGER NOT NULL, deleted_at REAL,
    size REAL NOT NULL, preview TEXT NOT NULL, UNIQUE (scope, id));
CREATE TABLE contents (scope TEXT NOT NULL, file_id TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (scope, file_id),
    FOREIGN KEY (scope, file_id) REFERENCES files (scope, id) ON DELETE CASCADE ON UPDATE CASCADE);
CREATE TABLE versions (
    position INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, file_id TEXT NOT NULL, id TEXT NOT NULL, timestamp REAL NOT NULL,
    label TEXT NOT NULL, data BLOB NOT NULL, UNIQUE (scope, file_id, id),
    FOREIGN KEY (scope, file_id) REFERENCES files (scope, id) ON DELETE CASCADE ON UPDATE CASCADE);
CREATE TABLE bases (scope TEXT NOT NULL, file_id TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (scope, file_id)) WITHOUT ROWID;
CREATE TABLE pending (
    scope TEXT NOT NULL, file_id TEXT NOT NULL, generation INTEGER NOT NULL, base TEXT, deleted INTEGER NOT NULL, blocked TEXT,
    PRIMARY KEY (scope, file_id)) WITHOUT ROWID;
CREATE TABLE attempts (scope TEXT NOT NULL, file_id TEXT NOT NULL, generation INTEGER NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (scope, file_id, revision)) WITHOUT ROWID;
CREATE TABLE remote (scope TEXT NOT NULL, file_id TEXT NOT NULL, revision TEXT NOT NULL, name TEXT, changed INTEGER NOT NULL, PRIMARY KEY (scope, file_id)) WITHOUT ROWID;
CREATE TABLE orphans (
    scope TEXT NOT NULL, revision TEXT NOT NULL, file_id TEXT NOT NULL, chunks INTEGER NOT NULL, digest TEXT NOT NULL, since REAL NOT NULL, attempts INTEGER NOT NULL,
    PRIMARY KEY (scope, revision)) WITHOUT ROWID;
CREATE TABLE chores (id INTEGER PRIMARY KEY AUTOINCREMENT, chore TEXT NOT NULL);
";

const FILE_COLUMNS: &str = "id, name, kind, created_at, updated_at, opened_at, starred, deleted_at, size, preview";
const READY_KEY: &str = "ready";
const GENERATION_KEY: &str = "generation";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Pending {
    pub id: String,
    pub generation: i64,
    pub base: Option<String>,
    pub deleted: bool,
    pub blocked: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Attempt {
    pub generation: i64,
    pub revision: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteFile {
    pub id: String,
    pub revision: String,
    pub name: Option<String>,
    pub changed: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Orphan {
    pub revision: String,
    pub file_id: String,
    pub chunks: usize,
    pub digest: String,
}

pub(crate) enum Remote<'a> {
    Missing,
    Found { revision: &'a str, record: &'a Record },
}

pub(crate) struct Store {
    connection: Connection,
}

fn read_meta(row: &Row) -> rusqlite::Result<FileMeta> {
    let kind: String = row.get(2)?;
    Ok(FileMeta {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: FileKind::parse(&kind).ok_or(rusqlite::Error::InvalidQuery)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        opened_at: row.get(5)?,
        starred: row.get(6)?,
        deleted_at: row.get(7)?,
        size: row.get(8)?,
        preview: row.get(9)?,
    })
}

fn read_pending(row: &Row) -> rusqlite::Result<Pending> {
    Ok(Pending { id: row.get(0)?, generation: row.get(1)?, base: row.get(2)?, deleted: row.get(3)?, blocked: row.get(4)? })
}

fn rows<T>(connection: &Connection, sql: &str, scope: &str, read: impl FnMut(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut statement = connection.prepare_cached(sql)?;
    let items = statement.query_map([scope], read)?.collect::<rusqlite::Result<Vec<T>>>()?;
    Ok(items)
}

fn get_meta(connection: &Connection, scope: &str, id: &str) -> Result<Option<FileMeta>> {
    let sql = format!("SELECT {FILE_COLUMNS} FROM files WHERE scope = ?1 AND id = ?2");
    Ok(connection.prepare_cached(&sql)?.query_row([scope, id], read_meta).optional()?)
}

fn put_meta(connection: &Connection, scope: &str, meta: &FileMeta) -> Result<()> {
    connection
        .prepare_cached(
            "INSERT INTO files (scope, id, name, kind, created_at, updated_at, opened_at, starred, deleted_at, size, preview)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT (scope, id) DO UPDATE SET name = excluded.name, kind = excluded.kind, created_at = excluded.created_at,
             updated_at = excluded.updated_at, opened_at = excluded.opened_at, starred = excluded.starred, deleted_at = excluded.deleted_at,
             size = excluded.size, preview = excluded.preview",
        )?
        .execute(params![
            scope, meta.id, meta.name, meta.kind.as_str(), meta.created_at, meta.updated_at, meta.opened_at, meta.starred, meta.deleted_at, meta.size, meta.preview
        ])?;
    Ok(())
}

fn get_content(connection: &Connection, scope: &str, id: &str) -> Result<Option<Packed>> {
    let mut statement = connection.prepare_cached("SELECT data FROM contents WHERE scope = ?1 AND file_id = ?2")?;
    Ok(statement.query_row([scope, id], |row| row.get(0).map(Packed)).optional()?)
}

fn put_content(connection: &Connection, scope: &str, id: &str, content: Option<&Packed>) -> Result<()> {
    match content {
        Some(content) => connection.execute("INSERT OR REPLACE INTO contents (scope, file_id, data) VALUES (?1, ?2, ?3)", params![scope, id, content.0])?,
        None => connection.execute("DELETE FROM contents WHERE scope = ?1 AND file_id = ?2", [scope, id])?,
    };
    Ok(())
}

fn get_versions(connection: &Connection, scope: &str, id: &str) -> Result<Vec<Version>> {
    let mut statement = connection.prepare_cached("SELECT id, timestamp, label, data FROM versions WHERE scope = ?1 AND file_id = ?2 ORDER BY position DESC")?;
    let versions = statement
        .query_map([scope, id], |row| Ok(Version { id: row.get(0)?, timestamp: row.get(1)?, label: row.get(2)?, content: Packed(row.get(3)?) }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(versions)
}

fn add_version(connection: &Connection, scope: &str, id: &str, version: &Version) -> Result<()> {
    connection.execute(
        "INSERT INTO versions (scope, file_id, id, timestamp, label, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![scope, id, version.id, version.timestamp, version.label, version.content.0],
    )?;
    Ok(())
}

fn put_versions(connection: &Connection, scope: &str, id: &str, versions: &[Version]) -> Result<()> {
    connection.execute("DELETE FROM versions WHERE scope = ?1 AND file_id = ?2", [scope, id])?;
    versions.iter().rev().try_for_each(|version| add_version(connection, scope, id, version))
}

fn put_record(connection: &Connection, scope: &str, record: &Record) -> Result<()> {
    let Some(meta) = &record.meta else {
        return drop_file(connection, scope, &record.id);
    };
    put_meta(connection, scope, meta)?;
    put_content(connection, scope, &record.id, record.content.as_ref())?;
    put_versions(connection, scope, &record.id, &record.versions)
}

fn drop_file(connection: &Connection, scope: &str, id: &str) -> Result<()> {
    connection.execute("DELETE FROM files WHERE scope = ?1 AND id = ?2", [scope, id])?;
    Ok(())
}

fn get_setting(connection: &Connection, key: &str) -> Result<Option<Vec<u8>>> {
    Ok(connection.prepare_cached("SELECT value FROM settings WHERE key = ?1")?.query_row([key], |row| row.get(0)).optional()?)
}

fn put_setting(connection: &Connection, key: &str, value: &[u8]) -> Result<()> {
    connection.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", params![key, value])?;
    Ok(())
}

fn next_generation(connection: &Connection) -> Result<i64> {
    let current = get_setting(connection, GENERATION_KEY)?.and_then(|bytes| bytes.try_into().ok()).map_or(0, i64::from_le_bytes);
    put_setting(connection, GENERATION_KEY, &(current + 1).to_le_bytes())?;
    Ok(current + 1)
}

fn get_pending(connection: &Connection, scope: &str, id: &str) -> Result<Option<Pending>> {
    let mut statement = connection.prepare_cached("SELECT file_id, generation, base, deleted, blocked FROM pending WHERE scope = ?1 AND file_id = ?2")?;
    Ok(statement.query_row([scope, id], read_pending).optional()?)
}

fn put_pending(connection: &Connection, scope: &str, id: &str, base: Option<&str>, deleted: bool) -> Result<()> {
    let generation = next_generation(connection)?;
    connection.execute(
        "INSERT OR REPLACE INTO pending (scope, file_id, generation, base, deleted, blocked) VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
        params![scope, id, generation, base, deleted],
    )?;
    Ok(())
}

fn drop_pending(connection: &Connection, scope: &str, id: &str) -> Result<()> {
    connection.execute("DELETE FROM pending WHERE scope = ?1 AND file_id = ?2", [scope, id])?;
    Ok(())
}

fn clear_attempts(connection: &Connection, scope: &str, id: &str) -> Result<()> {
    connection.execute("DELETE FROM attempts WHERE scope = ?1 AND file_id = ?2", [scope, id])?;
    Ok(())
}

fn read_orphan(row: &Row) -> rusqlite::Result<Orphan> {
    Ok(Orphan { revision: row.get(0)?, file_id: row.get(1)?, chunks: row.get::<_, i64>(2)? as usize, digest: row.get(3)? })
}

fn get_base(connection: &Connection, scope: &str, id: &str) -> Result<Option<String>> {
    let mut statement = connection.prepare_cached("SELECT revision FROM bases WHERE scope = ?1 AND file_id = ?2")?;
    Ok(statement.query_row([scope, id], |row| row.get(0)).optional()?)
}

fn put_base(connection: &Connection, scope: &str, id: &str, revision: Option<&str>) -> Result<()> {
    match revision {
        Some(revision) => connection.execute("INSERT OR REPLACE INTO bases (scope, file_id, revision) VALUES (?1, ?2, ?3)", [scope, id, revision])?,
        None => connection.execute("DELETE FROM bases WHERE scope = ?1 AND file_id = ?2", [scope, id])?,
    };
    Ok(())
}

fn queue_change(connection: &Connection, scope: &Scope, id: &str, deleted: bool) -> Result<()> {
    if !scope.is_account() {
        return Ok(());
    }
    let key = scope.key();
    let base = match get_pending(connection, &key, id)? {
        Some(pending) => pending.base,
        None => get_base(connection, &key, id)?,
    };
    put_pending(connection, &key, id, base.as_deref(), deleted)
}

fn begin_attempt(connection: &Connection, scope: &str, entry: &Pending) -> Result<Attempt> {
    let started: Option<String> = connection
        .query_row("SELECT revision FROM attempts WHERE scope = ?1 AND file_id = ?2 AND generation = ?3", params![scope, entry.id, entry.generation], |row| row.get(0))
        .optional()?;
    if let Some(revision) = started {
        return Ok(Attempt { generation: entry.generation, revision });
    }
    let attempt = Attempt { generation: entry.generation, revision: new_uuid() };
    connection.execute("INSERT INTO attempts (scope, file_id, generation, revision) VALUES (?1, ?2, ?3, ?4)", params![scope, entry.id, attempt.generation, attempt.revision])?;
    connection.execute(
        "DELETE FROM attempts WHERE scope = ?1 AND file_id = ?2 AND generation NOT IN
         (SELECT generation FROM attempts WHERE scope = ?1 AND file_id = ?2 ORDER BY generation DESC LIMIT ?3)",
        params![scope, entry.id, ATTEMPT_LIMIT],
    )?;
    Ok(attempt)
}

fn put_earlier_attempt(connection: &Connection, scope: &str, id: &str, revision: &str) -> Result<()> {
    connection.execute("INSERT INTO attempts (scope, file_id, generation, revision) VALUES (?1, ?2, ?3, ?4)", params![scope, id, BEFORE_IMPORT, revision])?;
    Ok(())
}

fn load_record(connection: &Connection, scope: &str, id: &str) -> Result<Record> {
    let meta = get_meta(connection, scope, id)?;
    if meta.is_none() {
        return Ok(Record::deleted(id));
    }
    Ok(Record { id: id.to_owned(), meta, content: get_content(connection, scope, id)?, versions: get_versions(connection, scope, id)? })
}

fn import_scope(scope: &Scope) -> String {
    format!("import:{}", scope.key())
}

fn imported_key(scope: &Scope) -> String {
    format!("imported:{}", scope.key())
}

fn publish_import(transaction: &Transaction, scope: &Scope, manifest: &ImportManifest) -> Result<()> {
    let (staging, key, done) = (import_scope(scope), scope.key(), imported_key(scope));
    if get_setting(transaction, &done)?.is_some() {
        return Err(CoreError::new("import/finished", "scope"));
    }
    let expected = |ids: &[String]| ids.iter().cloned().collect::<BTreeSet<_>>();
    if staged_ids(transaction, &staging, false)? != expected(&manifest.file_ids) || staged_ids(transaction, &staging, true)? != expected(&manifest.deleted_ids) {
        return Err(CoreError::new("import/incomplete", "staged files differ from the manifest"));
    }
    let occupied: i64 = transaction.query_row("SELECT (SELECT count(*) FROM files WHERE scope = ?1) + (SELECT count(*) FROM pending WHERE scope = ?1)", [&key], |row| row.get(0))?;
    if occupied > 0 {
        return Err(CoreError::new("import/not-empty", "scope"));
    }
    for table in IMPORTED_TABLES {
        transaction.execute(&format!("UPDATE {table} SET scope = ?2 WHERE scope = ?1"), [&staging, &key])?;
    }
    put_setting(transaction, &done, b"1")
}

fn staged_ids(connection: &Connection, staging: &str, deleted: bool) -> Result<BTreeSet<String>> {
    let sql = if deleted { "SELECT file_id FROM pending WHERE scope = ?1 AND deleted = 1" } else { "SELECT id FROM files WHERE scope = ?1" };
    Ok(rows(connection, sql, staging, |row| row.get(0))?.into_iter().collect())
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(BUSY_TIMEOUT)?;
        connection.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(()))?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "foreign_keys", true)?;
        connection.pragma_update(None, "cache_size", -PAGE_CACHE_KIB)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = transaction.pragma_query_value(None, "user_version", |row| row.get(0))?;
        match version {
            0 => {
                transaction.execute_batch(SCHEMA)?;
                transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
            }
            SCHEMA_VERSION => {}
            _ => return Err(CoreError::new("store/newer-version", version.to_string())),
        }
        originals::prepare(&transaction)?;
        transaction.commit()?;
        Ok(Self { connection })
    }

    fn write<T>(&mut self, change: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        let transaction = self.connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = change(&transaction)?;
        transaction.commit()?;
        Ok(value)
    }

    pub fn setting(&self, key: &str) -> Result<Option<Vec<u8>>> {
        get_setting(&self.connection, key)
    }

    pub fn set_setting(&mut self, key: &str, value: Option<&[u8]>) -> Result<()> {
        match value {
            Some(value) => put_setting(&self.connection, key, value),
            None => self.connection.execute("DELETE FROM settings WHERE key = ?1", [key]).map(|_| ()).map_err(Into::into),
        }
    }

    pub fn is_ready(&self) -> Result<bool> {
        Ok(self.setting(READY_KEY)?.is_some())
    }

    pub fn mark_ready(&mut self) -> Result<()> {
        put_setting(&self.connection, READY_KEY, b"1")
    }

    pub fn list_files(&self, scope: &Scope) -> Result<Vec<FileMeta>> {
        rows(&self.connection, &format!("SELECT {FILE_COLUMNS} FROM files WHERE scope = ?1 ORDER BY position DESC"), &scope.key(), read_meta)
    }

    pub fn load_content(&self, scope: &Scope, id: &str) -> Result<Option<Packed>> {
        get_content(&self.connection, &scope.key(), id)
    }

    pub fn save_file(&mut self, scope: &Scope, mut meta: FileMeta, content: Option<Packed>) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            if let Some(stored) = get_meta(transaction, &key, &meta.id)? {
                meta.starred = stored.starred;
                meta.deleted_at = stored.deleted_at;
                meta.opened_at = meta.opened_at.max(stored.opened_at);
            }
            put_meta(transaction, &key, &meta)?;
            if content.is_some() {
                put_content(transaction, &key, &meta.id, content.as_ref())?;
            }
            queue_change(transaction, scope, &meta.id, false)
        })
    }

    pub fn replace_file(&mut self, scope: &Scope, record: &Record) -> Result<()> {
        self.write(|transaction| {
            put_record(transaction, &scope.key(), record)?;
            queue_change(transaction, scope, &record.id, false)
        })
    }

    pub fn update_meta(&mut self, scope: &Scope, id: &str, patch: MetaPatch) -> Result<Option<FileMeta>> {
        let key = scope.key();
        self.write(|transaction| {
            let Some(mut meta) = get_meta(transaction, &key, id)? else {
                return Ok(None);
            };
            let local_only = patch.only_opens();
            patch.apply(&mut meta);
            meta.validate()?;
            put_meta(transaction, &key, &meta)?;
            if !local_only {
                queue_change(transaction, scope, id, false)?;
            }
            Ok(Some(meta))
        })
    }

    pub fn duplicate_file(&mut self, scope: &Scope, id: &str, new_id: &str, name: &str) -> Result<Option<FileMeta>> {
        let key = scope.key();
        self.write(|transaction| {
            let Some(source) = get_meta(transaction, &key, id)? else {
                return Ok(None);
            };
            if get_meta(transaction, &key, new_id)?.is_some() {
                return Err(CoreError::new("store/exists", "file identifier"));
            }
            let now = now_ms();
            let meta = FileMeta { id: new_id.to_owned(), name: name.to_owned(), created_at: now, updated_at: now, opened_at: now, starred: false, deleted_at: None, ..source };
            meta.validate()?;
            put_meta(transaction, &key, &meta)?;
            transaction.execute("INSERT INTO contents (scope, file_id, data) SELECT scope, ?3, data FROM contents WHERE scope = ?1 AND file_id = ?2", [&key, id, new_id])?;
            queue_change(transaction, scope, new_id, false)?;
            Ok(Some(meta))
        })
    }

    pub fn remove_file(&mut self, scope: &Scope, id: &str) -> Result<()> {
        self.write(|transaction| {
            drop_file(transaction, &scope.key(), id)?;
            queue_change(transaction, scope, id, true)
        })
    }

    pub fn version_infos(&self, scope: &Scope, id: &str) -> Result<Vec<VersionInfo>> {
        let mut statement = self.connection.prepare_cached("SELECT id, timestamp, label FROM versions WHERE scope = ?1 AND file_id = ?2 ORDER BY position DESC")?;
        let infos = statement
            .query_map([scope.key().as_str(), id], |row| Ok(VersionInfo { id: row.get(0)?, file_id: id.to_owned(), timestamp: row.get(1)?, label: row.get(2)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(infos)
    }

    pub fn version_content(&self, scope: &Scope, id: &str, version_id: &str) -> Result<Option<Packed>> {
        let content = self
            .connection
            .query_row("SELECT data FROM versions WHERE scope = ?1 AND file_id = ?2 AND id = ?3", [scope.key().as_str(), id, version_id], |row| row.get(0).map(Packed))
            .optional()?;
        Ok(content)
    }

    pub fn versions(&self, scope: &Scope, id: &str) -> Result<Vec<Version>> {
        get_versions(&self.connection, &scope.key(), id)
    }

    pub fn save_version(&mut self, scope: &Scope, id: &str, content: Packed, label: Option<&str>) -> Result<VersionInfo> {
        let key = scope.key();
        let label = label.filter(|label| !label.is_empty()).map_or_else(|| format!("Bản lưu {}", local_time_label()), str::to_owned);
        let version = Version { id: format!("v_{}", new_uuid()), timestamp: now_ms(), label, content };
        self.write(|transaction| {
            if get_meta(transaction, &key, id)?.is_none() {
                return Err(CoreError::new("store/missing-file", "Tài liệu không còn tồn tại."));
            }
            add_version(transaction, &key, id, &version)?;
            transaction.execute(
                "DELETE FROM versions WHERE scope = ?1 AND file_id = ?2 AND position NOT IN
                 (SELECT position FROM versions WHERE scope = ?1 AND file_id = ?2 ORDER BY position DESC LIMIT ?3)",
                params![key, id, MAX_VERSIONS as i64],
            )?;
            queue_change(transaction, scope, id, false)
        })?;
        Ok(VersionInfo { id: version.id, file_id: id.to_owned(), timestamp: version.timestamp, label: version.label })
    }

    pub fn restore_version(&mut self, scope: &Scope, id: &str, version_id: &str) -> Result<Option<Packed>> {
        let key = scope.key();
        self.write(|transaction| {
            let content = transaction
                .query_row("SELECT data FROM versions WHERE scope = ?1 AND file_id = ?2 AND id = ?3", [&key, id, version_id], |row| row.get(0).map(Packed))
                .optional()?;
            if let Some(content) = &content {
                put_content(transaction, &key, id, Some(content))?;
                if scope.is_account() {
                    transaction.execute("UPDATE files SET updated_at = ?3 WHERE scope = ?1 AND id = ?2", params![key, id, now_ms()])?;
                }
                queue_change(transaction, scope, id, false)?;
            }
            Ok(content)
        })
    }

    pub fn delete_version(&mut self, scope: &Scope, id: &str, version_id: &str) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            let removed = transaction.execute("DELETE FROM versions WHERE scope = ?1 AND file_id = ?2 AND id = ?3", [&key, id, version_id])?;
            if removed > 0 {
                queue_change(transaction, scope, id, false)?;
            }
            Ok(())
        })
    }

    pub fn begin_import(&self, scope: &Scope) -> Result<ImportProgress> {
        let finished = self.setting(&imported_key(scope))?.is_some();
        let staging = import_scope(scope);
        let staged = staged_ids(&self.connection, &staging, false)?.into_iter().chain(staged_ids(&self.connection, &staging, true)?);
        Ok(ImportProgress { finished, staged_ids: staged.collect() })
    }

    pub fn discard_import(&mut self, scope: &Scope) -> Result<()> {
        let staging = import_scope(scope);
        self.write(|transaction| {
            for table in IMPORTED_TABLES {
                transaction.execute(&format!("DELETE FROM {table} WHERE scope = ?1"), [&staging])?;
            }
            Ok(())
        })
    }

    pub fn import_file(&mut self, scope: &Scope, file: ImportedFile) -> Result<()> {
        if self.setting(&imported_key(scope))?.is_some() {
            return Err(CoreError::new("import/finished", "scope"));
        }
        let deleted = file.pending.as_ref().is_some_and(|pending| pending.deleted);
        let consistent = match &file.meta {
            Some(meta) => !deleted && meta.id == file.id,
            None => deleted && file.content.is_none(),
        };
        if !valid_id(&file.id) || !consistent || (file.pending.is_some() && !scope.is_account()) {
            return Err(CoreError::invalid_data("imported file"));
        }
        if let Some(meta) = &file.meta {
            meta.validate()?;
        }
        let versions = if file.meta.is_some() { parse_versions(file.versions, &file.id)? } else { Vec::new() };
        let record = Record { content: file.content.map(Packed::from_json).transpose()?, id: file.id, meta: file.meta, versions };
        let staging = import_scope(scope);
        self.write(|transaction| {
            put_record(transaction, &staging, &record)?;
            put_base(transaction, &staging, &record.id, file.base_revision.as_deref())?;
            drop_pending(transaction, &staging, &record.id)?;
            clear_attempts(transaction, &staging, &record.id)?;
            if let Some(pending) = file.pending {
                put_pending(transaction, &staging, &record.id, pending.base_revision.unwrap_or(file.base_revision).as_deref(), pending.deleted)?;
                if let Some(revision) = pending.attempt {
                    put_earlier_attempt(transaction, &staging, &record.id, &revision)?;
                }
            }
            Ok(())
        })
    }

    pub fn finish_import(&mut self, scope: &Scope, manifest: &ImportManifest) -> Result<()> {
        self.write(|transaction| publish_import(transaction, scope, manifest))
    }

    pub fn complete_import(&mut self, imports: &[ScopeImport]) -> Result<()> {
        self.write(|transaction| {
            imports.iter().try_for_each(|import| publish_import(transaction, &import.scope, &import.manifest))?;
            put_setting(transaction, READY_KEY, b"1")
        })
    }

    pub fn push_chore(&mut self, chore: &WebChore) -> Result<()> {
        let text = serde_json::to_string(chore).map_err(|_| CoreError::invalid_data("chore"))?;
        self.write(|transaction| {
            transaction.execute("INSERT INTO chores (chore) VALUES (?1)", [text])?;
            match chore {
                WebChore::CopySource { from, to } => originals::copy(transaction, from, to),
                WebChore::RemoveSource { id } => originals::remove(transaction, id),
                WebChore::AutoSave { .. } => Ok(()),
            }
        })
    }

    pub fn save_original(&mut self, id: &str, name: &str, bytes: &[u8]) -> Result<()> {
        originals::save(&self.connection, id, name, bytes)
    }

    pub fn original(&self, id: &str) -> Result<Option<Original>> {
        originals::load(&self.connection, id)
    }

    pub fn copy_original(&mut self, from: &str, to: &str) -> Result<()> {
        originals::copy(&self.connection, from, to)
    }

    pub fn remove_original(&mut self, id: &str) -> Result<()> {
        originals::remove(&self.connection, id)
    }

    pub fn chores(&self) -> Result<Vec<(i64, WebChore)>> {
        let mut statement = self.connection.prepare_cached("SELECT id, chore FROM chores ORDER BY id")?;
        let entries = statement.query_map([], |row| Ok((row.get(0)?, row.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
        entries.into_iter().map(|(id, text)| Ok((id, serde_json::from_str(&text).map_err(|_| CoreError::new("store/corrupt", "chore"))?))).collect()
    }

    pub fn finish_chore(&mut self, id: i64) -> Result<()> {
        self.connection.execute("DELETE FROM chores WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn queue_unsynced(&mut self, scope: &Scope) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            let sql = "SELECT id FROM files WHERE scope = ?1 AND id NOT IN (SELECT file_id FROM bases WHERE scope = ?1) AND id NOT IN (SELECT file_id FROM pending WHERE scope = ?1)";
            rows(transaction, sql, &key, |row| row.get::<_, String>(0))?.iter().try_for_each(|id| put_pending(transaction, &key, id, None, false))
        })
    }

    pub fn pending(&self, scope: &Scope) -> Result<Vec<Pending>> {
        rows(&self.connection, "SELECT file_id, generation, base, deleted, blocked FROM pending WHERE scope = ?1 ORDER BY generation", &scope.key(), read_pending)
    }

    pub fn pending_count(&self, scope: &Scope) -> Result<u32> {
        Ok(self.connection.prepare_cached("SELECT count(*) FROM pending WHERE scope = ?1")?.query_row([scope.key()], |row| row.get(0))?)
    }

    pub fn has_pending(&self, scope: &Scope, id: &str) -> Result<bool> {
        Ok(get_pending(&self.connection, &scope.key(), id)?.is_some())
    }

    pub fn base(&self, scope: &Scope, id: &str) -> Result<Option<String>> {
        get_base(&self.connection, &scope.key(), id)
    }

    pub fn may_sync(&self, scope: &Scope) -> Result<bool> {
        Ok(self.is_ready()? || self.setting(&imported_key(scope))?.is_some())
    }

    pub fn own_attempt(&self, scope: &Scope, id: &str, revision: &str) -> Result<Option<Attempt>> {
        let mut statement = self.connection.prepare_cached("SELECT generation, revision FROM attempts WHERE scope = ?1 AND file_id = ?2 AND revision = ?3")?;
        Ok(statement.query_row([scope.key().as_str(), id, revision], |row| Ok(Attempt { generation: row.get(0)?, revision: row.get(1)? })).optional()?)
    }

    pub fn prepare_upload(&mut self, scope: &Scope, entry: &Pending) -> Result<Option<(Record, Attempt)>> {
        let key = scope.key();
        self.write(|transaction| {
            if get_pending(transaction, &key, &entry.id)?.map(|pending| pending.generation) != Some(entry.generation) {
                return Ok(None);
            }
            let attempt = begin_attempt(transaction, &key, entry)?;
            Ok(Some((load_record(transaction, &key, &entry.id)?, attempt)))
        })
    }

    pub fn adopt_own_commit(&mut self, scope: &Scope, id: &str, attempt: &Attempt) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            put_base(transaction, &key, id, Some(&attempt.revision))?;
            transaction.execute("DELETE FROM pending WHERE scope = ?1 AND file_id = ?2 AND generation = ?3", params![key, id, attempt.generation])?;
            transaction.execute("UPDATE pending SET base = ?3 WHERE scope = ?1 AND file_id = ?2", [&key, id, &attempt.revision])?;
            transaction.execute("DELETE FROM attempts WHERE scope = ?1 AND file_id = ?2 AND generation <= ?3", params![key, id, attempt.generation])?;
            Ok(())
        })
    }

    pub fn block(&mut self, scope: &Scope, id: &str, generation: i64, message: &str) -> Result<()> {
        self.connection.execute("UPDATE pending SET blocked = ?4 WHERE scope = ?1 AND file_id = ?2 AND generation = ?3", params![scope.key(), id, generation, message])?;
        Ok(())
    }

    pub fn adopt_remote(&mut self, scope: &Scope, revision: &str, record: &Record) -> Result<bool> {
        let key = scope.key();
        self.write(|transaction| {
            if get_pending(transaction, &key, &record.id)?.is_some() || get_base(transaction, &key, &record.id)?.as_deref() == Some(revision) {
                return Ok(false);
            }
            put_record(transaction, &key, record)?;
            put_base(transaction, &key, &record.id, Some(revision))?;
            clear_attempts(transaction, &key, &record.id)?;
            Ok(true)
        })
    }

    pub fn queued_record(&self, scope: &Scope, id: &str) -> Result<Option<(Pending, Record)>> {
        let key = scope.key();
        match get_pending(&self.connection, &key, id)? {
            Some(pending) => Ok(Some((pending, load_record(&self.connection, &key, id)?))),
            None => Ok(None),
        }
    }

    pub fn accept_same(&mut self, scope: &Scope, pending: &Pending, revision: &str) -> Result<bool> {
        let key = scope.key();
        self.write(|transaction| {
            let queued = get_pending(transaction, &key, &pending.id)?.is_some_and(|current| current.generation == pending.generation);
            if queued {
                drop_pending(transaction, &key, &pending.id)?;
                put_base(transaction, &key, &pending.id, Some(revision))?;
                clear_attempts(transaction, &key, &pending.id)?;
            }
            Ok(queued)
        })
    }

    pub fn keep_both(&mut self, scope: &Scope, pending: &Pending, mine: Record, remote: Remote) -> Result<bool> {
        let (key, id) = (scope.key(), pending.id.as_str());
        self.write(|transaction| {
            if get_pending(transaction, &key, id)?.map(|current| current.generation) != Some(pending.generation) {
                return Ok(false);
            }
            drop_pending(transaction, &key, id)?;
            clear_attempts(transaction, &key, id)?;
            if let Some(meta) = mine.meta.clone() {
                let copy_id = new_uuid();
                let name = format!("{} (bản xung đột {})", meta.name, local_time_label());
                let copy = Record { id: copy_id.clone(), meta: Some(FileMeta { id: copy_id.clone(), name, ..meta }), ..mine };
                put_record(transaction, &key, &copy)?;
                put_pending(transaction, &key, &copy_id, None, false)?;
            }
            match remote {
                Remote::Found { revision, record } => {
                    put_base(transaction, &key, id, Some(revision))?;
                    put_record(transaction, &key, record)?;
                }
                Remote::Missing => {
                    put_base(transaction, &key, id, None)?;
                    drop_file(transaction, &key, id)?;
                }
            }
            Ok(true)
        })
    }

    pub fn remote_files(&self, scope: &Scope) -> Result<Vec<RemoteFile>> {
        rows(&self.connection, "SELECT file_id, revision, name, changed FROM remote WHERE scope = ?1", &scope.key(), |row| {
            Ok(RemoteFile { id: row.get(0)?, revision: row.get(1)?, name: row.get(2)?, changed: row.get(3)? })
        })
    }

    pub fn see_remote(&mut self, scope: &Scope, files: &[RemoteFile]) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            let mut statement = transaction.prepare_cached(
                "INSERT INTO remote (scope, file_id, revision, name, changed) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (scope, file_id) DO UPDATE SET revision = excluded.revision, name = excluded.name, changed = excluded.changed
                 WHERE excluded.changed >= remote.changed",
            )?;
            files.iter().try_for_each(|file| statement.execute(params![key, file.id, file.revision, file.name, file.changed]).map(|_| ()))?;
            Ok(())
        })
    }

    pub fn forget_remote(&mut self, scope: &Scope) -> Result<()> {
        self.connection.execute("DELETE FROM remote WHERE scope = ?1", [scope.key()])?;
        Ok(())
    }

    pub fn suspect_orphan(&mut self, scope: &Scope, orphan: &Orphan) -> Result<()> {
        let key = scope.key();
        self.write(|transaction| {
            transaction.execute(
                "INSERT INTO orphans (scope, revision, file_id, chunks, digest, since, attempts) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
                 ON CONFLICT (scope, revision) DO UPDATE SET chunks = max(chunks, excluded.chunks), digest = excluded.digest",
                params![key, orphan.revision, orphan.file_id, orphan.chunks as i64, orphan.digest, now_ms()],
            )?;
            transaction.execute(
                "DELETE FROM orphans WHERE scope = ?1 AND revision NOT IN (SELECT revision FROM orphans WHERE scope = ?1 ORDER BY since DESC LIMIT ?2)",
                params![key, ORPHAN_LIMIT],
            )?;
            Ok(())
        })
    }

    pub fn orphan(&self, scope: &Scope, revision: &str) -> Result<Option<Orphan>> {
        let mut statement = self.connection.prepare_cached("SELECT revision, file_id, chunks, digest FROM orphans WHERE scope = ?1 AND revision = ?2")?;
        Ok(statement.query_row([scope.key().as_str(), revision], read_orphan).optional()?)
    }

    pub fn forget_orphan(&mut self, scope: &Scope, revision: &str) -> Result<()> {
        self.connection.execute("DELETE FROM orphans WHERE scope = ?1 AND revision = ?2", [&scope.key(), revision])?;
        Ok(())
    }

    pub fn orphan_failed(&mut self, scope: &Scope, revision: &str) -> Result<()> {
        self.connection.execute("UPDATE orphans SET attempts = attempts + 1 WHERE scope = ?1 AND revision = ?2", [&scope.key(), revision])?;
        self.connection.execute("DELETE FROM orphans WHERE scope = ?1 AND attempts >= ?2", params![scope.key(), ORPHAN_MAX_ATTEMPTS])?;
        Ok(())
    }

    pub fn orphans(&self, scope: &Scope, now: f64, limit: usize) -> Result<Vec<Orphan>> {
        let mut statement = self.connection.prepare_cached("SELECT revision, file_id, chunks, digest FROM orphans WHERE scope = ?1 AND since <= ?2 ORDER BY since LIMIT ?3")?;
        let found = statement
            .query_map(params![scope.key(), now - ORPHAN_SAFE_AGE_MS, limit as i64], read_orphan)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(found)
    }
}

pub(crate) fn versions_json(versions: &[Version], file_id: &str) -> Result<Vec<u8>> {
    let mut json = Vec::new();
    write_versions(&mut json, versions, file_id)?;
    Ok(json)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
