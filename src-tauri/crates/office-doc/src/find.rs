use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::inline::{Inline, OBJECT};
use crate::margins::MarginOf;
use crate::tree::{self, Position};
use serde_json::Value as Json;
use regex::{Captures, Regex, RegexBuilder};
use std::ops::Range;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub text: String,
    pub match_case: bool,
    pub match_accents: bool,
    pub whole_words: bool,
    pub pattern: bool,
}

pub(crate) struct Finder<'a> {
    query: &'a Query,
    pattern: Option<Regex>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub words: usize,
    pub characters: usize,
    pub characters_without_spaces: usize,
    pub paragraphs: usize,
}

const MARGINS: [(MarginOf, &str); 3] = [(MarginOf::Every, ""), (MarginOf::First, "differentFirstPage"), (MarginOf::Even, "differentOddEven")];
const MOST_DIGITS: usize = 2;
const BASES: [(&str, char); 7] = [
    ("àáảãạăằắẳẵặâầấẩẫậ", 'a'),
    ("èéẻẽẹêềếểễệ", 'e'),
    ("ìíỉĩị", 'i'),
    ("òóỏõọôồốổỗộơờớởỡợ", 'o'),
    ("ùúủũụưừứửữự", 'u'),
    ("ỳýỷỹỵ", 'y'),
    ("đ", 'd'),
];

fn group_at(after: &str, found: &Captures) -> Option<(usize, String)> {
    let word = |group: Option<regex::Match>| group.map_or_else(String::new, |group| group.as_str().to_owned());
    match after.chars().next()? {
        '$' => Some((1, "$".to_owned())),
        '&' => Some((1, word(found.get(0)))),
        '<' => {
            let end = after.find('>')?;
            Some((end + 1, word(found.name(&after[1..end]))))
        }
        _ => {
            let digits = after.bytes().take(MOST_DIGITS).take_while(u8::is_ascii_digit).count();
            (1..=digits).rev().find_map(|len| {
                let index = after[..len].parse::<usize>().ok().filter(|index| (1..found.len()).contains(index))?;
                Some((len, word(found.get(index))))
            })
        }
    }
}

fn expanded(template: &str, found: &Captures) -> String {
    let (mut out, mut rest) = (String::new(), template);
    while let Some(at) = rest.find('$') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        match group_at(rest, found) {
            Some((len, words)) => {
                out.push_str(&words);
                rest = &rest[len..];
            }
            None => out.push('$'),
        }
    }
    out.push_str(rest);
    out.replace(OBJECT, "")
}

fn is_combining_mark(letter: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&letter)
}

fn base_letter(letter: char) -> char {
    let lower = letter.to_lowercase().next().unwrap_or(letter);
    let Some(base) = BASES.iter().find(|group| group.0.contains(lower)).map(|group| group.1) else { return letter };
    if lower == letter { base } else { base.to_ascii_uppercase() }
}

impl<'a> Finder<'a> {
    fn of(query: &'a Query) -> Option<Self> {
        let pattern = if query.pattern && !query.text.is_empty() {
            let source: String = query.text.nfc().collect();
            Some(RegexBuilder::new(&source).case_insensitive(!query.match_case).build().ok()?)
        } else {
            None
        };
        Some(Self { query, pattern })
    }

    fn matches(&self, text: &str) -> Vec<Range<usize>> {
        let Some(pattern) = &self.pattern else { return self.query.matches(text) };
        pattern.find_iter(text).map(|found| found.range()).filter(|range| !range.is_empty() && self.query.fits(text, range)).collect()
    }

    fn swaps(&self, text: &str, with: &str) -> Vec<(Range<usize>, String)> {
        let Some(pattern) = &self.pattern else { return self.query.matches(text).into_iter().map(|range| (range, with.to_owned())).collect() };
        let whole = |found: &Captures| found.get(0).map_or(0..0, |whole| whole.range());
        pattern.captures_iter(text).filter(|found| !whole(found).is_empty() && self.query.fits(text, &whole(found))).map(|found| (whole(&found), expanded(with, &found))).collect()
    }
}

impl Query {
    pub fn is_broken(&self) -> bool {
        Finder::of(self).is_none()
    }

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
        let joins = |letter: Option<char>| letter.is_some_and(|letter| letter.is_alphanumeric() || letter == '_');
        !self.whole_words || !(joins(text[..range.start].chars().next_back()) || joins(text[range.end..].chars().next()))
    }
}

fn margin_keys(page: &Fields) -> impl Iterator<Item = &'static str> + use<'_> {
    MARGINS.into_iter().filter(|entry| entry.1.is_empty() || page.flag(entry.1)).flat_map(|entry| entry.0.keys())
}

fn replace_in_margins(page: &mut Fields, finder: &Finder, with: &str) {
    for key in margin_keys(page).collect::<Vec<_>>() {
        let Some(mut text) = page.text(key) else { continue };
        let found = finder.swaps(&text, with);
        found.iter().rev().for_each(|(range, with)| text.replace_range(range.clone(), with));
        if !found.is_empty() {
            page.set(key, &Json::from(text));
        }
    }
}

impl Document {
    fn found_by<T>(&self, search: impl Fn(&str) -> Vec<(Range<usize>, T)>) -> Vec<(Selection, T)> {
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        let mut found = Vec::new();
        for (path, node) in tree::leaves(&self.blocks, &start, &[usize::MAX]) {
            let Some(inline) = node.inline() else { continue };
            let place = |offset| Position::new(path.clone(), offset);
            found.extend(search(&inline.text).into_iter().map(|(range, extra)| (Selection { anchor: place(range.start), head: place(range.end) }, extra)));
        }
        found
    }

    pub fn find(&self, query: &Query) -> Vec<Selection> {
        let Some(finder) = Finder::of(query) else { return Vec::new() };
        self.found_by(|text| finder.matches(text).into_iter().map(|range| (range, ())).collect()).into_iter().map(|found| found.0).collect()
    }

    pub fn replace(&mut self, found: &Selection, text: &str) {
        self.replace_each(&[(found.clone(), text.to_owned())]);
    }

    pub fn replace_found(&mut self, query: &Query, found: &Selection, text: &str) -> bool {
        let Some(finder) = Finder::of(query) else { return false };
        let Some(swap) = self.found_by(|words| finder.swaps(words, text)).into_iter().find(|swap| swap.0 == *found) else { return false };
        self.replace_each(&[swap]);
        true
    }

    pub fn found_in_margins(&self, query: &Query) -> usize {
        let Some(finder) = Finder::of(query) else { return 0 };
        let page = self.page();
        margin_keys(page).filter_map(|key| page.text(key)).map(|text| finder.matches(&text).len()).sum()
    }

    pub fn replace_all(&mut self, query: &Query, text: &str) -> usize {
        let Some(finder) = Finder::of(query) else { return 0 };
        let swaps = self.found_by(|words| finder.swaps(words, text));
        let in_margins = self.found_in_margins(query);
        self.as_one(|document| {
            document.replace_each(&swaps);
            if in_margins > 0 {
                document.change_page(|page| replace_in_margins(page, &finder, text));
            }
        });
        swaps.len() + in_margins
    }

    fn replace_each(&mut self, swaps: &[(Selection, String)]) {
        let Some((first, text)) = swaps.first() else { return };
        self.transact(StepKind::Other, |document| {
            for (hit, text) in swaps.iter().rev() {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::doc;
    use serde_json::json;

    fn written(text: &str) -> Document {
        doc(json!([{"type": "paragraph", "content": [{"type": "text", "text": text}]}]))
    }

    fn words(document: &Document) -> String {
        document.blocks()[0].inline().unwrap().text.clone()
    }

    #[test]
    fn a_pattern_finds_and_fills_its_groups() {
        let mut document = written("Ngày 05/12, NGÀY 7/1 và ngày_9/9");
        let query = Query { text: r"ngày (\d+)/(?<month>\d+)".into(), pattern: true, match_accents: true, ..Query::default() };
        assert_eq!(document.find(&query).len(), 2);
        assert_eq!(document.find(&Query { match_case: true, ..query.clone() }).len(), 0);
        assert_eq!(document.replace_all(&query, "$<month>-$1 [$&] $$ $9"), 2);
        assert_eq!(words(&document), "12-05 [Ngày 05/12] $ $9, 1-7 [NGÀY 7/1] $ $9 và ngày_9/9");
        assert!(document.undo() && !document.can_undo());
    }

    #[test]
    fn a_broken_pattern_changes_nothing() {
        let mut document = written("a(b");
        let query = Query { text: "a(".into(), pattern: true, ..Query::default() };
        assert!(query.is_broken() && document.find(&query).is_empty());
        assert_eq!(document.replace_all(&query, "x"), 0);
        assert!(!Query { pattern: false, ..query.clone() }.is_broken());
        let empty = Query { text: "x*".into(), pattern: true, ..Query::default() };
        assert!(document.find(&empty).is_empty());
        assert!(!document.can_undo());
    }

    #[test]
    fn one_hit_is_replaced_with_its_own_groups() {
        let mut document = written("cam 3, cam 45");
        let query = Query { text: r"cam (\d+)".into(), pattern: true, whole_words: true, ..Query::default() };
        let second = document.find(&query)[1].clone();
        assert!(document.replace_found(&query, &second, "$1 quả cam"));
        assert_eq!(words(&document), "cam 3, 45 quả cam");
        assert!(!document.replace_found(&query, &second, "x"));
    }
}
