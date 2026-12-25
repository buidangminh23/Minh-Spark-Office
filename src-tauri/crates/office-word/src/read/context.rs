use super::comments::Comments;
use super::inline::Inline;
use super::numbering::Numbering;
use super::shapes::Boxed;
use super::styles::Styles;
use super::trace::Trace;
use crate::package::Package;
use crate::relations::Relations;
use crate::Notice;
use std::collections::{BTreeSet, HashMap, HashSet};

pub const MAX_NESTING: usize = 10;

#[derive(Clone, Copy, Debug)]
pub struct Room {
    pub content_width: f64,
    pub margin_left: f64,
}

#[derive(Debug, Default)]
pub struct Notes {
    pub foot: HashMap<String, String>,
    pub end: HashMap<String, String>,
}

pub struct Context<'a> {
    pub package: Package<'a>,
    pub styles: Styles,
    pub numbering: Numbering,
    pub relations: Relations,
    pub bookmarks: HashSet<String>,
    pub notes: Notes,
    pub comments: Comments,
    pub room: Room,
    pub jumps: Vec<Inline>,
    pub boxes: Vec<Boxed>,
    pub section_kinds: Vec<String>,
    pub sections: usize,
    pub depth: usize,
    pub notices: BTreeSet<Notice>,
    pub trace: Trace,
}
