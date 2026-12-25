use std::fmt;

#[derive(Debug)]
pub enum DocError {
    NotADocument,
    Json(serde_json::Error),
}

impl fmt::Display for DocError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotADocument => write!(formatter, "the file does not hold a text document"),
            Self::Json(error) => write!(formatter, "the document is not valid JSON: {error}"),
        }
    }
}

impl std::error::Error for DocError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::NotADocument => None,
            Self::Json(error) => Some(error),
        }
    }
}

impl From<serde_json::Error> for DocError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}
