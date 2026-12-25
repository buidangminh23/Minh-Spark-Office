use crate::atom::Atom;
use crate::fields::Fields;
use crate::marks::{Mark, Marks};
use crate::node::Attrs;
use std::ops::Range;
use std::sync::Arc;

pub const BREAK: char = '\n';
pub const OBJECT: char = '\u{fffc}';

#[derive(Debug, PartialEq)]
pub struct Picture {
    pub attrs: Fields,
}

impl Picture {
    pub fn source(&self) -> Option<&str> {
        let raw = self.attrs.raw("src")?;
        let text = raw.strip_prefix('"')?.strip_suffix('"')?;
        (!text.contains('\\')).then_some(text)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Piece {
    Text,
    Break,
    Image(Arc<Picture>),
    Atom(Arc<Atom>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub len: usize,
    pub piece: Piece,
    pub marks: Marks,
    pub rest: Attrs,
}

impl Run {
    fn joins(&self, next: &Self) -> bool {
        self.piece == Piece::Text && next.piece == Piece::Text && self.marks == next.marks && self.rest == next.rest
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inline {
    pub text: String,
    pub runs: Vec<Run>,
}

impl Inline {
    pub fn plain(text: &str, marks: Marks) -> Self {
        let mut inline = Self::default();
        if !text.is_empty() {
            inline.push(text, Piece::Text, marks, None);
        }
        inline
    }

    pub fn line_break(marks: Marks) -> Self {
        let mut inline = Self::default();
        inline.push(BREAK.encode_utf8(&mut [0; 4]), Piece::Break, marks, None);
        inline
    }

    pub fn image(picture: Arc<Picture>) -> Self {
        let mut inline = Self::default();
        inline.push(OBJECT.encode_utf8(&mut [0; 4]), Piece::Image(picture), Marks::default(), None);
        inline
    }

    pub fn atom(atom: Arc<Atom>, marks: Marks) -> Self {
        let mut inline = Self::default();
        inline.push(OBJECT.encode_utf8(&mut [0; 4]), Piece::Atom(atom), marks, None);
        inline
    }

    pub fn push(&mut self, text: &str, piece: Piece, marks: Marks, rest: Attrs) {
        self.text.push_str(text);
        self.runs.push(Run { len: text.len(), piece, marks, rest });
    }

    pub fn len(&self) -> usize {
        self.text.len()
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    pub fn ranges(&self) -> impl Iterator<Item = (Range<usize>, &Run)> {
        self.runs.iter().scan(0, |at, run| {
            let start = *at;
            *at += run.len;
            Some((start..*at, run))
        })
    }

    pub fn images(&self) -> impl Iterator<Item = (Range<usize>, &Arc<Picture>)> {
        self.ranges().filter_map(|(range, run)| match &run.piece {
            Piece::Image(picture) => Some((range, picture)),
            _ => None,
        })
    }

    pub fn atoms(&self) -> impl Iterator<Item = (Range<usize>, &Arc<Atom>)> {
        self.ranges().filter_map(|(range, run)| match &run.piece {
            Piece::Atom(atom) => Some((range, atom)),
            _ => None,
        })
    }

    pub fn change_atom(&mut self, at: usize, atom: Arc<Atom>) {
        let Some(index) = self.ranges().position(|(range, run)| range.start == at && matches!(run.piece, Piece::Atom(_))) else { return };
        self.runs[index].piece = Piece::Atom(atom);
    }

    pub fn change_picture(&mut self, at: usize, picture: Arc<Picture>) {
        let Some(index) = self.ranges().position(|(range, run)| range.start == at && matches!(run.piece, Piece::Image(_))) else { return };
        self.runs[index].piece = Piece::Image(picture);
    }

    pub fn words(&self) -> String {
        self.ranges().filter(|(_, run)| run.piece == Piece::Text).map(|(range, _)| &self.text[range]).collect()
    }

    fn cut_at(&mut self, at: usize) -> usize {
        let mut start = 0;
        for index in 0..self.runs.len() {
            let len = self.runs[index].len;
            if at <= start {
                return index;
            }
            if at < start + len {
                let mut tail = self.runs[index].clone();
                tail.len = start + len - at;
                self.runs[index].len = at - start;
                self.runs.insert(index + 1, tail);
                return index + 1;
            }
            start += len;
        }
        self.runs.len()
    }

    pub fn split_off(&mut self, at: usize) -> Self {
        let run = self.cut_at(at);
        Self { text: self.text.split_off(at), runs: self.runs.split_off(run) }
    }

    pub fn append(&mut self, mut other: Self) {
        self.text.push_str(&other.text);
        if let (Some(last), Some(first)) = (self.runs.last_mut(), other.runs.first()) {
            if last.joins(first) {
                last.len += first.len;
                other.runs.remove(0);
            }
        }
        self.runs.append(&mut other.runs);
    }

    pub fn insert(&mut self, at: usize, other: Self) {
        let tail = self.split_off(at);
        self.append(other);
        self.append(tail);
    }

    pub fn remove(&mut self, range: Range<usize>) {
        let mut tail = self.split_off(range.start);
        self.append(tail.split_off(range.len()));
    }

    pub fn slice(&self, range: Range<usize>) -> Self {
        let mut part = self.clone();
        part.split_off(range.end);
        part.split_off(range.start)
    }

    pub fn restyle(&mut self, range: Range<usize>, change: impl Fn(&Marks) -> Marks) {
        let mut middle = self.split_off(range.start);
        let tail = middle.split_off(range.len());
        for run in std::mem::take(&mut middle.runs) {
            let marks = change(&run.marks);
            self.append(Self { text: String::new(), runs: vec![Run { marks, ..run }] });
        }
        self.text.push_str(&middle.text);
        self.append(tail);
    }

    pub fn marks_at(&self, at: usize) -> Marks {
        let before = self.ranges().find(|(range, _)| range.start < at && at <= range.end);
        let Some((range, run)) = before.or_else(|| self.ranges().next()) else { return Marks::default() };
        let next = self.runs_from(at).filter(|_| at > 0);
        let goes_on = |mark: &Mark| (at > 0 && at < range.end) || next.is_some_and(|next| next.marks.iter().any(|other| other == mark));
        if matches!(run.piece, Piece::Image(_)) {
            return Marks::default();
        }
        run.marks.iter().filter(|mark| !mark.kind.stops_at_end() || goes_on(mark)).cloned().collect::<Vec<_>>().into()
    }

    fn runs_from(&self, at: usize) -> Option<&Run> {
        self.ranges().find(|(range, _)| range.start == at).map(|(_, run)| run)
    }
}
