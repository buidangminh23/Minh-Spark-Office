use crate::atom::{Atom, AtomKind};
use crate::citations::{sources, CitationStyle, Source, LOST_SOURCE};
use crate::dates::format_date;
use crate::fields::Fields;
use crate::markers::{letters, roman};
use crate::merge::is_merge;
use crate::notable::{Notable, What};
use crate::tree::Path;
use chrono::{DateTime, Local};
use std::collections::HashMap;

const NOTE_SYMBOLS: [&str; 5] = ["*", "†", "‡", "§", "¶"];
const LOST_TARGET: &str = "[không tìm thấy]";
const EMPTY_FACTS: [(&str, &str); 3] = [("subject", "[Chủ đề]"), ("keywords", "[Từ khoá]"), ("company", "[Đơn vị]")];

#[derive(Clone, Debug, PartialEq)]
pub struct ListLine {
    pub text: String,
    pub level: u8,
    pub page: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MergeLook {
    #[default]
    Usual,
    Lit,
    Bare,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MergeSight {
    pub values: Option<Vec<String>>,
    pub look: MergeLook,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Labels {
    pub words: Vec<(Path, usize, String)>,
    pub lists: Vec<(Path, Vec<ListLine>)>,
    pub merge: MergeLook,
}

impl Labels {
    pub fn word(&self, path: &[usize], offset: usize) -> &str {
        self.known(path, offset).unwrap_or_default()
    }

    pub fn known(&self, path: &[usize], offset: usize) -> Option<&str> {
        self.words.iter().find(|entry| entry.1 == offset && entry.0 == path).map(|entry| entry.2.as_str())
    }

    pub fn lines(&self, path: &[usize]) -> &[ListLine] {
        self.lists.iter().find(|entry| entry.0 == path).map_or(&[], |entry| &entry.1)
    }

    pub fn is_empty(&self) -> bool {
        self.words.is_empty() && self.lists.is_empty() && self.merge == MergeLook::Usual
    }
}

pub struct Entry<'a> {
    pub slot: usize,
    pub page: usize,
    pub notable: &'a Notable,
}

pub struct Facts<'a> {
    pub page: &'a Fields,
    pub title: &'a str,
    pub pages: usize,
    pub words: usize,
    pub first_number: usize,
    pub merge: &'a MergeSight,
}

pub struct Ledger<'a> {
    pub entries: Vec<Entry<'a>>,
    pub facts: Facts<'a>,
    pub sources: Vec<Source>,
    pub style: CitationStyle,
    pub cited: Vec<String>,
    marks: HashMap<String, (String, usize)>,
    now: DateTime<Local>,
}

pub fn note_label(number: usize, format: &str) -> String {
    let number = number.max(1);
    match format {
        "lower-alpha" => letters(number),
        "lower-roman" => roman(number),
        "symbol" => NOTE_SYMBOLS[(number - 1) % NOTE_SYMBOLS.len()].repeat((number - 1) / NOTE_SYMBOLS.len() + 1),
        _ => number.to_string(),
    }
}

impl<'a> Ledger<'a> {
    pub fn new(entries: Vec<Entry<'a>>, facts: Facts<'a>) -> Self {
        let mut cited: Vec<String> = Vec::new();
        let mut marks = HashMap::new();
        for entry in &entries {
            let Some(atom) = entry.notable.atom() else { continue };
            match atom.kind {
                AtomKind::Citation => {
                    let id = atom.word("sourceId");
                    if !cited.contains(&id) {
                        cited.push(id);
                    }
                }
                AtomKind::Bookmark => {
                    marks.entry(atom.word("name")).or_insert_with(|| (entry.notable.words.clone(), entry.page));
                }
                _ => {}
            }
        }
        let style = CitationStyle::parse(&facts.page.text("citationStyle").unwrap_or_default());
        Self { sources: sources(facts.page), style, cited, marks, now: Local::now(), entries, facts }
    }

    pub fn number_of(&self, page: usize) -> usize {
        self.facts.first_number + page
    }

    fn citation(&self, id: &str) -> String {
        let Some(source) = self.sources.iter().find(|source| source.id == id) else { return LOST_SOURCE.to_owned() };
        source.label(self.style, self.cited.iter().position(|cited| cited == id).unwrap_or(0) + 1)
    }

    fn reference(&self, atom: &Atom) -> String {
        let target = atom.word("target");
        match self.marks.get(&target) {
            None => LOST_TARGET.to_owned(),
            Some((_, page)) if atom.word("show") == "page" => format!("trang {}", self.number_of(*page)),
            Some((words, _)) if words.is_empty() => target,
            Some((words, _)) => words.clone(),
        }
    }

    fn field(&self, atom: &Atom, page: usize) -> String {
        let kind = atom.attrs.text("kind").unwrap_or_else(|| "date".to_owned());
        let title = self.facts.title;
        let property = |key: &str| self.facts.page.json("properties").and_then(|known| known[key].as_str().map(str::to_owned)).filter(|text| !text.is_empty());
        match kind.as_str() {
            "page" => self.number_of(page).to_string(),
            "numpages" => self.facts.pages.to_string(),
            "numwords" => self.facts.words.to_string(),
            "date" | "time" => {
                let format = atom.word("format");
                let usual = if kind == "time" { "time" } else { "short" };
                format_date(if format.is_empty() { usual } else { &format }, &self.now)
            }
            "filename" => title.to_owned(),
            "title" => title.rsplit_once('.').map_or(title, |parts| parts.0).to_owned(),
            _ => property(&kind).unwrap_or_else(|| EMPTY_FACTS.iter().find(|entry| entry.0 == kind).map_or("", |entry| entry.1).to_owned()),
        }
    }

    pub fn note_words(&self) -> HashMap<(usize, usize), String> {
        let page = self.facts.page;
        let format = |key: &str, usual: &str| page.text(key).unwrap_or_else(|| usual.to_owned());
        let (foot, end) = (format("footnoteFormat", "decimal"), format("endnoteFormat", "lower-roman"));
        let by_page = page.text("footnoteRestart").as_deref() == Some("page");
        let start = page.number("footnoteStart").map_or(1, |start| start.max(1.0) as usize);
        let (mut feet, mut ends, mut last) = (0, 0, 0);
        let mut labels = HashMap::new();
        for (index, entry) in self.entries.iter().enumerate() {
            let Some(atom) = entry.notable.atom().filter(|atom| atom.kind == AtomKind::Note) else { continue };
            let label = if atom.is_end_note() {
                ends += 1;
                note_label(ends, &end)
            } else {
                feet = if by_page && entry.page != last { 1 } else { feet + 1 };
                last = entry.page;
                note_label(if by_page { feet } else { feet + start - 1 }, &foot)
            };
            labels.insert((entry.slot, index), label);
        }
        labels
    }

    fn word(&self, atom: &Atom, page: usize) -> Option<String> {
        match atom.kind {
            AtomKind::Citation => Some(self.citation(&atom.word("sourceId"))),
            AtomKind::CrossRef => Some(self.reference(atom)),
            AtomKind::DocField => Some(self.field(atom, page)),
            _ => None,
        }
    }

    pub fn labels(&self, slots: usize) -> Vec<Labels> {
        let mut labels: Vec<Labels> = (0..slots).map(|_| Labels::default()).collect();
        let notes = self.note_words();
        let mut equations = 0;
        let mut values = self.facts.merge.values.iter().flatten();
        for (index, entry) in self.entries.iter().enumerate() {
            let Notable { path, offset, what, .. } = entry.notable;
            match what {
                What::Atom(atom) if atom.kind == AtomKind::Equation => {
                    if atom.equation().numbered {
                        equations += 1;
                        labels[entry.slot].words.push((path.clone(), *offset, format!("({equations})")));
                    }
                }
                What::Atom(atom) if is_merge(atom) => {
                    labels[entry.slot].merge = self.facts.merge.look;
                    labels[entry.slot].words.extend(values.next().map(|value| (path.clone(), *offset, value.clone())));
                }
                What::Atom(atom) => {
                    if let Some(word) = notes.get(&(entry.slot, index)).cloned().or_else(|| self.word(atom, entry.page)) {
                        labels[entry.slot].words.push((path.clone(), *offset, word));
                    }
                }
                What::List(node) => labels[entry.slot].lists.push((path.clone(), self.list(node).into_iter().map(|line| line.0).collect())),
                What::Heading(_) | What::Caption(_) => {}
            }
        }
        labels
    }
}
