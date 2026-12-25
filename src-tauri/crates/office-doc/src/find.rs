use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::inline::{Inline, OBJECT};
use crate::margins::MarginOf;
use crate::tree::{self, Position};
use serde_json::Value as Json;
use std::ops::Range;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub text: String,
    pub match_case: bool,
    pub match_accents: bool,
    pub whole_words: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub words: usize,
    pub characters: usize,
    pub characters_without_spaces: usize,
    pub paragraphs: usize,
}

const MARGINS: [(MarginOf, &str); 3] = [(MarginOf::Every, ""), (MarginOf::First, "differentFirstPage"), (MarginOf::Even, "differentOddEven")];
const BASES: [(&str, char); 7] = [
    ("àáảãạăằắẳẵặâầấẩẫậ", 'a'),
    ("èéẻẽẹêềếểễệ", 'e'),
    ("ìíỉĩị", 'i'),
    ("òóỏõọôồốổỗộơờớởỡợ", 'o'),
    ("ùúủũụưừứửữự", 'u'),
    ("ỳýỷỹỵ", 'y'),
    ("đ", 'd'),
];

fn is_combining_mark(letter: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&letter)
}

fn base_letter(letter: char) -> char {
    let lower = letter.to_lowercase().next().unwrap_or(letter);
    let Some(base) = BASES.iter().find(|group| group.0.contains(lower)).map(|group| group.1) else { return letter };
    if lower == letter { base } else { base.to_ascii_uppercase() }
}

impl Query {
    fn folded(&self, text: &str) -> Vec<(char, Range<usize>)> {
        let mut letters: Vec<(char, Range<usize>)> = Vec::with_capacity(text.len());
        for (at, letter) in text.char_indices() {
            let end = at + letter.len_utf8();
            if is_combining_mark(letter) && !self.match_accents {
                letters.iter_mut().rev().take_while(|entry| entry.1.end == at).for_each(|entry| entry.1.end = end);
                continue;
            }
            let letter = if self.match_accents { letter } else { base_letter(letter) };
            if self.match_case {
                letters.push((letter, at..end));
            } else {
                letters.extend(letter.to_lowercase().filter(|letter| self.match_accents || !is_combining_mark(*letter)).map(|letter| (letter, at..end)));
            }
        }
        letters
    }

    fn matches(&self, text: &str) -> Vec<Range<usize>> {
        let wanted: Vec<char> = self.folded(&self.text).into_iter().map(|letter| letter.0).collect();
        let letters = self.folded(text);
        let mut found = Vec::new();
        let mut at = 0;
        while !wanted.is_empty() && at + wanted.len() <= letters.len() {
            let next = at + wanted.len();
            let range = letters[at].1.start..letters[next - 1].1.end;
            let whole = (at == 0 || letters[at - 1].1 != letters[at].1) && letters.get(next).is_none_or(|after| after.1 != letters[next - 1].1);
            let marked = text[range.end..].starts_with(is_combining_mark);
            if whole && !marked && letters[at..next].iter().map(|letter| letter.0).eq(wanted.iter().copied()) && self.fits(text, &range) {
                found.push(range);
                at = next;
            } else {
                at += 1;
            }
        }
        found
    }

    fn fits(&self, text: &str, range: &Range<usize>) -> bool {
        let joins = |letter: Option<char>| letter.is_some_and(char::is_alphanumeric);
        !self.whole_words || !(joins(text[..range.start].chars().next_back()) || joins(text[range.end..].chars().next()))
    }
}

fn margin_keys(page: &Fields) -> impl Iterator<Item = &'static str> + use<'_> {
    MARGINS.into_iter().filter(|entry| entry.1.is_empty() || page.flag(entry.1)).flat_map(|entry| entry.0.keys())
}

fn replace_in_margins(page: &mut Fields, query: &Query, with: &str) {
    for key in margin_keys(page).collect::<Vec<_>>() {
        let Some(mut text) = page.text(key) else { continue };
        let found = query.matches(&text);
        found.iter().rev().for_each(|range| text.replace_range(range.clone(), with));
        if !found.is_empty() {
            page.set(key, &Json::from(text));
        }
    }
}

impl Document {
    pub fn find(&self, query: &Query) -> Vec<Selection> {
        let end = [usize::MAX];
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        let mut found = Vec::new();
        for (path, node) in tree::leaves(&self.blocks, &start, &end) {
            let Some(inline) = node.inline() else { continue };
            let place = |offset| Position::new(path.clone(), offset);
            found.extend(query.matches(&inline.text).into_iter().map(|range| Selection { anchor: place(range.start), head: place(range.end) }));
        }
        found
    }

    pub fn replace(&mut self, found: &Selection, text: &str) {
        self.replace_each(std::slice::from_ref(found), text);
    }

    pub fn found_in_margins(&self, query: &Query) -> usize {
        let page = self.page();
        margin_keys(page).filter_map(|key| page.text(key)).map(|text| query.matches(&text).len()).sum()
    }

    pub fn replace_all(&mut self, query: &Query, text: &str) -> usize {
        let found = self.find(query);
        let in_margins = self.found_in_margins(query);
        self.as_one(|document| {
            document.replace_each(&found, text);
            if in_margins > 0 {
                document.change_page(|page| replace_in_margins(page, query, text));
            }
        });
        found.len() + in_margins
    }

    fn replace_each(&mut self, found: &[Selection], text: &str) {
        let Some(first) = found.first() else { return };
        self.transact(StepKind::Other, |document| {
            for hit in found.iter().rev() {
                if document.is_tracking() {
                    document.replace_tracked(hit, text);
                    continue;
                }
                let range = hit.anchor.offset..hit.head.offset;
                document.edit_leaf(&hit.anchor.path, |node| {
                    let Some(inline) = node.inline_mut().filter(|inline| inline.text.get(range.clone()).is_some()) else { return };
                    let marks = inline.slice(range.clone()).marks_at(1);
                    inline.remove(range.clone());
                    inline.insert(range.start, Inline::plain(text, marks));
                });
            }
            if !document.is_tracking() {
                document.place(first.anchor.path.clone(), first.anchor.offset + text.len());
            }
        });
    }

    fn replace_tracked(&mut self, hit: &Selection, text: &str) {
        self.select(hit.clone());
        let marks = self.typing_marks();
        self.delete_selection();
        self.insert_inline(Inline::plain(text, marks));
    }

    pub fn counts(&self) -> Counts {
        let mut counts = Counts::default();
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        for (_, node) in tree::leaves(&self.blocks, &start, &[usize::MAX]) {
            let Some(inline) = node.inline() else { continue };
            let text = inline.text.split(OBJECT);
            for part in text {
                counts.words += part.split_whitespace().count();
                counts.characters += part.chars().map(char::len_utf16).sum::<usize>();
                counts.characters_without_spaces += part.chars().filter(|letter| !letter.is_whitespace()).map(char::len_utf16).sum::<usize>();
            }
            counts.paragraphs += usize::from(!inline.is_empty());
        }
        counts
    }
}
