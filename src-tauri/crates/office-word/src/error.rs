use std::fmt;

#[derive(Debug)]
pub enum WordError {
    NotWord,
    LegacyFormat,
    Encrypted,
    TooLarge,
    Xml(String),
    Zip(zip::result::ZipError),
    Io(std::io::Error),
    Json(serde_json::Error),
}

impl fmt::Display for WordError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotWord => write!(formatter, "the file is not a Word document"),
            Self::LegacyFormat => write!(formatter, "the file uses the old .doc format; save it as .docx first"),
            Self::Encrypted => write!(formatter, "the file is protected with a password"),
            Self::TooLarge => write!(formatter, "the file is too large or too deeply nested to open safely"),
            Self::Xml(error) => write!(formatter, "the file holds damaged XML: {error}"),
            Self::Zip(error) => write!(formatter, "the file is a damaged package: {error}"),
            Self::Io(error) => write!(formatter, "the file could not be read: {error}"),
            Self::Json(error) => write!(formatter, "the document is not valid JSON: {error}"),
        }
    }
}

impl std::error::Error for WordError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Zip(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Json(error) => Some(error),
            _ => None,
        }
    }
}

impl From<zip::result::ZipError> for WordError {
    fn from(error: zip::result::ZipError) -> Self {
        Self::Zip(error)
    }
}

impl From<std::io::Error> for WordError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for WordError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}
