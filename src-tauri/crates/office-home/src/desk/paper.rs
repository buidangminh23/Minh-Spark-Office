use crate::pdf::{self, Reader};
use crate::sheet::{self, Book};
use crate::{Act, Kind};
use office_core::FileKind;

pub(crate) struct Button {
    pub label: &'static str,
    pub icon: &'static str,
    pub act: Act,
    pub filled: bool,
}

pub(crate) struct Facts {
    pub kind: FileKind,
    pub shown: Kind,
    pub request: &'static str,
    pub name: &'static str,
    pub ending: &'static str,
    pub preview: &'static str,
    pub saved: &'static str,
    pub buttons: &'static [Button],
    pub ribbons: &'static [&'static str],
    pub first_ribbon: i32,
}

pub(crate) enum Paper {
    Sheet(Box<Book>),
    Pdf(Box<Reader>),
}

const ALL: [&Facts; 2] = [&sheet::FACTS, &pdf::FACTS];

pub(super) fn facts_of(kind: FileKind) -> Option<&'static Facts> {
    ALL.into_iter().find(|facts| facts.kind == kind)
}

pub(super) fn facts_for(request: &str) -> Option<&'static Facts> {
    ALL.into_iter().find(|facts| facts.request == request)
}

pub(super) const fn button(label: &'static str, icon: &'static str) -> Button {
    Button { label, icon, act: Act::Full, filled: false }
}

fn told(error: impl ToString) -> String {
    error.to_string()
}

impl Paper {
    pub fn blank(kind: FileKind, name: &str) -> Result<Self, String> {
        match kind {
            FileKind::Pdf => Reader::blank().map(Box::new).map(Self::Pdf),
            _ => Book::blank(name).map(Box::new).map(Self::Sheet),
        }
    }

    pub fn open(kind: FileKind, bytes: &[u8]) -> Result<Option<Self>, String> {
        Ok(match kind {
            FileKind::Sheet => Book::open(bytes)?.map(Box::new).map(Self::Sheet),
            FileKind::Pdf => Reader::open(bytes)?.map(Box::new).map(Self::Pdf),
            _ => None,
        })
    }

    pub fn facts(&self) -> &'static Facts {
        match self {
            Self::Sheet(_) => &sheet::FACTS,
            Self::Pdf(_) => &pdf::FACTS,
        }
    }

    pub fn bytes(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::Sheet(book) => book.document.bytes().map_err(told),
            Self::Pdf(reader) => reader.document.bytes().map_err(told),
        }
    }

    pub fn revision(&self) -> u64 {
        match self {
            Self::Sheet(book) => book.document.revision(),
            Self::Pdf(reader) => reader.document.revision(),
        }
    }

    pub fn is_changed(&self) -> bool {
        match self {
            Self::Sheet(book) => book.document.is_changed(),
            Self::Pdf(reader) => reader.document.is_changed(),
        }
    }

    pub fn mark_saved(&mut self, revision: u64) {
        match self {
            Self::Sheet(book) => book.document.mark_saved(revision),
            Self::Pdf(reader) => reader.document.mark_saved(revision),
        }
    }

    pub fn mark_unsaved(&mut self) {
        match self {
            Self::Sheet(book) => book.document.mark_unsaved(),
            Self::Pdf(reader) => reader.document.mark_changed(),
        }
    }

    pub fn steps(&self) -> (bool, bool) {
        match self {
            Self::Sheet(book) => (book.document.can_undo(), book.document.can_redo()),
            Self::Pdf(_) => (false, false),
        }
    }

    pub fn swap(&mut self, other: Self) -> Result<(), String> {
        match (self, other) {
            (Self::Sheet(book), Self::Sheet(other)) => book.swap(other.document).map_err(told),
            (Self::Pdf(reader), Self::Pdf(other)) => {
                reader.swap(other.document);
                Ok(())
            }
            _ => Err("the stored file is of another kind".to_owned()),
        }
    }
}
