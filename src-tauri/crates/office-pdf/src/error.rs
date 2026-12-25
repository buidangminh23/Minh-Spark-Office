use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PdfError {
    Locked,
    Unreadable,
    NoRange,
    BadRange { text: String, pages: usize },
    NoSuchPage(usize),
    NothingLeft,
    NoMargin,
    MarginTooWide(usize),
    NotPortable { name: String, file: usize },
    MergedFile { file: usize, locked: bool },
    BadImage,
    Failed(String),
}

impl fmt::Display for PdfError {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Locked => formatter.write_str("the file is encrypted"),
            Self::Unreadable => formatter.write_str("the file structure cannot be read"),
            Self::NoRange => formatter.write_str("no page range"),
            Self::BadRange { text, pages } => write!(formatter, "bad range {text} for {pages} pages"),
            Self::NoSuchPage(page) => write!(formatter, "no page {page}"),
            Self::NothingLeft => formatter.write_str("every page would be removed"),
            Self::NoMargin => formatter.write_str("no margin"),
            Self::MarginTooWide(page) => write!(formatter, "margins too wide for page {page}"),
            Self::NotPortable { name, file } => write!(formatter, "file {file} holds {name}"),
            Self::MergedFile { file, .. } => write!(formatter, "file {file} cannot be read"),
            Self::BadImage => formatter.write_str("the image cannot be read"),
            Self::Failed(detail) => formatter.write_str(detail),
        }
    }
}

impl std::error::Error for PdfError {}

impl From<lopdf::Error> for PdfError {
    fn from(error: lopdf::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

impl From<std::io::Error> for PdfError {
    fn from(error: std::io::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

impl From<serde_json::Error> for PdfError {
    fn from(error: serde_json::Error) -> Self {
        Self::Failed(error.to_string())
    }
}
