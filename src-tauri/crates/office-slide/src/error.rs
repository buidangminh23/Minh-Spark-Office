use std::fmt;

#[derive(Debug)]
pub enum SlideError {
    Content(String),
    NoSlide,
    NoElement,
    LastSlide,
    NotEditable,
}

impl fmt::Display for SlideError {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Content(detail) => write!(formatter, "unreadable presentation: {detail}"),
            Self::NoSlide => formatter.write_str("no such slide"),
            Self::NoElement => formatter.write_str("no such element"),
            Self::LastSlide => formatter.write_str("the only slide cannot be deleted"),
            Self::NotEditable => formatter.write_str("this element does not hold editable text"),
        }
    }
}

impl std::error::Error for SlideError {}

impl From<serde_json::Error> for SlideError {
    fn from(error: serde_json::Error) -> Self {
        Self::Content(error.to_string())
    }
}
