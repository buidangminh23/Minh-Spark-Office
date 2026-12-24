use std::fmt;

#[derive(Debug)]
pub enum SheetError {
    Content(String),
    NoSheet,
    Formula(String),
}

impl fmt::Display for SheetError {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Content(detail) => write!(formatter, "unreadable workbook: {detail}"),
            Self::NoSheet => formatter.write_str("no such sheet"),
            Self::Formula(detail) => write!(formatter, "formula engine: {detail}"),
        }
    }
}

impl std::error::Error for SheetError {}

impl From<serde_json::Error> for SheetError {
    fn from(error: serde_json::Error) -> Self {
        Self::Content(error.to_string())
    }
}
