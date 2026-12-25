use crate::doc::{self, Writing};
use crate::pdf::{self, Reader};
use crate::sheet::{self, Book};
use crate::slide::{self, Deck};
use super::Group;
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
    pub contexts: &'static [(&'static str, &'static [Group])],
    pub first_ribbon: i32,
}

pub(crate) enum Paper {
    Sheet(Box<Book>),
    Pdf(Box<Reader>),
    Slide(Box<Deck>),
    Doc(Box<Writing>),
}

const ALL: [&Facts; 4] = [&sheet::FACTS, &pdf::FACTS, &slide::FACTS, &doc::FACTS];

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
            FileKind::Slide => Deck::blank().map(Box::new).map(Self::Slide),
            FileKind::Doc => Writing::blank().map(Box::new).map(Self::Doc),
            _ => Book::blank(name).map(Box::new).map(Self::Sheet),
        }
    }

    pub fn open(kind: FileKind, bytes: &[u8]) -> Result<Option<Self>, String> {
        Ok(match kind {
            FileKind::Sheet => Book::open(bytes)?.map(Box::new).map(Self::Sheet),
            FileKind::Pdf => Reader::open(bytes)?.map(Box::new).map(Self::Pdf),
            FileKind::Slide => Deck::open(bytes)?.map(Box::new).map(Self::Slide),
            FileKind::Doc => Writing::open(bytes)?.map(Box::new).map(Self::Doc),
            _ => None,
        })
    }

    pub fn facts(&self) -> &'static Facts {
        match self {
            Self::Sheet(_) => &sheet::FACTS,
            Self::Pdf(_) => &pdf::FACTS,
            Self::Slide(_) => &slide::FACTS,
            Self::Doc(_) => &doc::FACTS,
        }
    }

    pub fn bytes(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::Sheet(book) => book.document.bytes().map_err(told),
            Self::Pdf(reader) => reader.document.bytes().map_err(told),
            Self::Slide(deck) => deck.document.bytes().map_err(told),
            Self::Doc(writing) => writing.document.bytes().map_err(told),
        }
    }

    pub fn revision(&self) -> u64 {
        match self {
            Self::Sheet(book) => book.document.revision(),
            Self::Pdf(reader) => reader.document.revision(),
            Self::Slide(deck) => deck.document.revision(),
            Self::Doc(writing) => writing.document.revision(),
        }
    }

    pub fn is_changed(&self) -> bool {
        match self {
            Self::Sheet(book) => book.document.is_changed(),
            Self::Pdf(reader) => reader.document.is_changed(),
            Self::Slide(deck) => deck.document.is_changed(),
            Self::Doc(writing) => writing.document.is_changed(),
        }
    }

    pub fn mark_saved(&mut self, revision: u64) {
        match self {
            Self::Sheet(book) => book.document.mark_saved(revision),
            Self::Pdf(reader) => reader.document.mark_saved(revision),
            Self::Slide(deck) => deck.document.mark_saved(revision),
            Self::Doc(writing) => writing.document.mark_saved(revision),
        }
    }

    pub fn mark_unsaved(&mut self) {
        match self {
            Self::Sheet(book) => book.document.mark_unsaved(),
            Self::Pdf(reader) => reader.document.mark_changed(),
            Self::Slide(deck) => deck.document.mark_unsaved(),
            Self::Doc(writing) => writing.document.mark_unsaved(),
        }
    }

    pub fn steps(&self) -> (bool, bool) {
        match self {
            Self::Sheet(book) => (book.document.can_undo(), book.document.can_redo()),
            Self::Pdf(_) => (false, false),
            Self::Slide(deck) => (deck.document.can_undo(), deck.document.can_redo()),
            Self::Doc(writing) => (writing.document.can_undo(), writing.document.can_redo()),
        }
    }

    pub fn swap(&mut self, other: Self) -> Result<(), String> {
        match (self, other) {
            (Self::Sheet(book), Self::Sheet(other)) => book.swap(other.document).map_err(told),
            (Self::Pdf(reader), Self::Pdf(other)) => {
                reader.swap(other.document);
                Ok(())
            }
            (Self::Slide(deck), Self::Slide(other)) => {
                deck.swap(other.document);
                Ok(())
            }
            (Self::Doc(writing), Self::Doc(other)) => {
                writing.swap(other.document);
                Ok(())
            }
            _ => Err("the stored file is of another kind".to_owned()),
        }
    }
}
