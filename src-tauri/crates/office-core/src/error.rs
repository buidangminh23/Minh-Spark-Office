use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError {
    code: String,
    detail: String,
}

pub type Result<T> = std::result::Result<T, CoreError>;

impl CoreError {
    pub fn new(code: &str, detail: impl Into<String>) -> Self {
        Self { code: code.to_owned(), detail: detail.into() }
    }

    pub fn invalid_data(detail: &str) -> Self {
        Self::new("cloud/invalid-data", detail)
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn is(&self, codes: &[&str]) -> bool {
        codes.contains(&self.code.as_str())
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for CoreError {}

impl From<rusqlite::Error> for CoreError {
    fn from(error: rusqlite::Error) -> Self {
        let code = match error.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DiskFull) => "store/disk-full",
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => "store/busy",
            Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => "store/corrupt",
            _ => "store/failed",
        };
        Self::new(code, error.sqlite_error_code().map_or_else(|| "database".to_owned(), |code| format!("{code:?}")))
    }
}

impl From<std::io::Error> for CoreError {
    fn from(error: std::io::Error) -> Self {
        Self::new("store/io", format!("{:?}", error.kind()))
    }
}
