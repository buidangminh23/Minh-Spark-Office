use crate::error::Result;
use rusqlite::{params, Connection, OptionalExtension};

const TABLE: &str = "CREATE TABLE IF NOT EXISTS originals (file_id TEXT PRIMARY KEY, name TEXT NOT NULL, data BLOB NOT NULL)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Original {
    pub name: String,
    pub bytes: Vec<u8>,
}

pub(crate) fn prepare(connection: &Connection) -> Result<()> {
    connection.execute_batch(TABLE)?;
    Ok(())
}

pub(crate) fn save(connection: &Connection, id: &str, name: &str, bytes: &[u8]) -> Result<()> {
    connection.execute("INSERT OR REPLACE INTO originals (file_id, name, data) VALUES (?1, ?2, ?3)", params![id, name, bytes])?;
    Ok(())
}

pub(crate) fn load(connection: &Connection, id: &str) -> Result<Option<Original>> {
    let read = |row: &rusqlite::Row| Ok(Original { name: row.get(0)?, bytes: row.get(1)? });
    Ok(connection.query_row("SELECT name, data FROM originals WHERE file_id = ?1", [id], read).optional()?)
}

pub(crate) fn copy(connection: &Connection, from: &str, to: &str) -> Result<()> {
    connection.execute("INSERT OR REPLACE INTO originals (file_id, name, data) SELECT ?2, name, data FROM originals WHERE file_id = ?1", [from, to])?;
    Ok(())
}

pub(crate) fn remove(connection: &Connection, id: &str) -> Result<()> {
    connection.execute("DELETE FROM originals WHERE file_id = ?1", [id])?;
    Ok(())
}
