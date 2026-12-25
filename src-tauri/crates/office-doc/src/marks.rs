use crate::fields::Fields;
use crate::node::Attrs;
use serde_json::Value as Json;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum MarkKind {
    Link,
    TextStyle,
    Bold,
    Code,
    Italic,
    Strike,
    Underline,
    Highlight,
    Subscript,
    Superscript,
    Comment,
    Insertion,
    Deletion,
    FormatChange,
}

const NAMES: [(MarkKind, &str); 14] = [
    (MarkKind::Link, "link"),
    (MarkKind::TextStyle, "textStyle"),
    (MarkKind::Bold, "bold"),
    (MarkKind::Code, "code"),
    (MarkKind::Italic, "italic"),
    (MarkKind::Strike, "strike"),
    (MarkKind::Underline, "underline"),
    (MarkKind::Highlight, "highlight"),
    (MarkKind::Subscript, "subscript"),
    (MarkKind::Superscript, "superscript"),
    (MarkKind::Comment, "comment"),
    (MarkKind::Insertion, "insertion"),
    (MarkKind::Deletion, "deletion"),
    (MarkKind::FormatChange, "formatChange"),
];

impl MarkKind {
    pub fn parse(name: &str) -> Option<Self> {
        NAMES.iter().find(|entry| entry.1 == name).map(|entry| entry.0)
    }

    pub fn name(self) -> &'static str {
        NAMES.iter().find(|entry| entry.0 == self).map_or("", |entry| entry.1)
    }

    pub fn stops_at_end(self) -> bool {
        matches!(self, Self::Link | Self::Comment | Self::Insertion | Self::Deletion | Self::FormatChange)
    }

    fn rival(self) -> Option<Self> {
        match self {
            Self::Subscript => Some(Self::Superscript),
            Self::Superscript => Some(Self::Subscript),
            Self::Insertion => Some(Self::Deletion),
            Self::Deletion => Some(Self::Insertion),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub kind: MarkKind,
    pub attrs: Attrs,
    pub rest: Attrs,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Marks(Option<Arc<[Mark]>>);

impl From<Vec<Mark>> for Marks {
    fn from(marks: Vec<Mark>) -> Self {
        Self((!marks.is_empty()).then(|| marks.into()))
    }
}

impl Marks {
    pub fn iter(&self) -> impl Iterator<Item = &Mark> {
        self.0.iter().flat_map(|marks| marks.iter())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    pub fn get(&self, kind: MarkKind) -> Option<&Mark> {
        self.iter().find(|mark| mark.kind == kind)
    }

    pub fn has(&self, kind: MarkKind) -> bool {
        self.get(kind).is_some()
    }

    pub fn attr(&self, kind: MarkKind, key: &str) -> Option<String> {
        self.get(kind)?.attrs.as_ref()?.text(key).filter(|text| !text.is_empty())
    }

    pub fn without(&self, kind: MarkKind) -> Self {
        if !self.has(kind) {
            return self.clone();
        }
        self.iter().filter(|mark| mark.kind != kind).cloned().collect::<Vec<_>>().into()
    }

    pub fn with(&self, kind: MarkKind, attrs: Attrs) -> Self {
        let dropped = |mark: &Mark| mark.kind == kind || Some(mark.kind) == kind.rival();
        let mut marks: Vec<Mark> = self.iter().filter(|mark| !dropped(mark)).cloned().collect();
        let at = marks.iter().position(|mark| mark.kind > kind).unwrap_or(marks.len());
        marks.insert(at, Mark { kind, attrs, rest: None });
        marks.into()
    }

    pub fn styled(&self, key: &str, value: &Json) -> Self {
        let old = self.get(MarkKind::TextStyle);
        let mut attrs = old.and_then(|mark| mark.attrs.as_deref().cloned()).unwrap_or_default();
        attrs.set(key, value);
        if attrs.iter().all(|(_, raw)| raw == "null") {
            return self.without(MarkKind::TextStyle);
        }
        self.with(MarkKind::TextStyle, Some(Arc::new(attrs)))
    }

    pub fn highlighted(&self, color: Option<&str>) -> Self {
        match color {
            Some(color) => self.with(MarkKind::Highlight, Some(Arc::new(Fields::from([("color", color.into())])))),
            None => self.without(MarkKind::Highlight),
        }
    }
}
