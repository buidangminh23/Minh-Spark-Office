use crate::codec::Record;
use crate::error::Result;
use crate::store::RemoteFile;
use std::future::Future;

pub(crate) struct Fetched {
    pub revision: String,
    pub record: Record,
    pub changed: i64,
}

#[allow(clippy::large_enum_variant)]
pub(crate) enum Written {
    Committed(i64),
    Conflict(Option<Fetched>),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Change {
    Files(Vec<RemoteFile>),
    Reset,
    Current,
}

pub(crate) trait RemoteWorkspace {
    fn list(&self) -> impl Future<Output = Result<Vec<RemoteFile>>>;
    fn read(&self, id: &str) -> impl Future<Output = Result<Option<Fetched>>>;
    fn write(&self, record: &Record, base: Option<&str>, revision: &str) -> impl Future<Output = Result<Written>>;
    fn listen(&self, on_change: &dyn Fn(Change) -> Result<()>) -> impl Future<Output = Result<()>>;
    fn tidy(&self) -> impl Future<Output = Result<()>>;
}
