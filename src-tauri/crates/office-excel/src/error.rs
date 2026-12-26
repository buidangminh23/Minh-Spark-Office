use std::fmt;

#[derive(Debug)]
pub enum ExcelError {
    NotExcel,
    LegacyFormat,
    Encrypted,
    TooLarge,
    NeedsFullEditor(String),
    Xml(String),
    Zip(zip::result::ZipError),
    Io(std::io::Error),
    Json(serde_json::Error),
}

impl ExcelError {
    pub(crate) fn needs(part: impl Into<String>) -> Self {
        Self::NeedsFullEditor(part.into())
    }
}

impl fmt::Display for ExcelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotExcel => write!(formatter, "the file is not an Excel workbook"),
            Self::LegacyFormat => write!(formatter, "the file uses the old .xls format"),
            Self::Encrypted => write!(formatter, "the file is protected with a password"),
            Self::TooLarge => write!(formatter, "the file is too large or too deeply nested to open safely"),
            Self::NeedsFullEditor(part) => write!(formatter, "only the full editor shows this part of the workbook: {part}"),
            Self::Xml(error) => write!(formatter, "the file holds damaged XML: {error}"),
            Self::Zip(error) => write!(formatter, "the file is a damaged package: {error}"),
            Self::Io(error) => write!(formatter, "the file could not be read: {error}"),
            Self::Json(error) => write!(formatter, "the workbook could not be stored: {error}"),
        }
    }
}

impl std::error::Error for ExcelError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Zip(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Json(error) => Some(error),
            _ => None,
        }
    }
}

impl From<zip::result::ZipError> for ExcelError {
    fn from(error: zip::result::ZipError) -> Self {
        Self::Zip(error)
    }
}

impl From<std::io::Error> for ExcelError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for ExcelError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}
