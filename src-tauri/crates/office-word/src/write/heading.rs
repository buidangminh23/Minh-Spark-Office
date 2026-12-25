use super::attrs::Attrs;
use super::build::{counted, valued};
use super::numbers::{Level, Levels, Number};
use super::Writer;
use crate::numbers::{css_format, number_text, token_value};
use crate::xml::Element;
use std::collections::BTreeMap;

const GUESSES: [&str; 4] = ["upperRoman", "upperLetter", "lowerRoman", "lowerLetter"];
const HEADINGS: f64 = 6.0;

#[derive(Debug, Default)]
pub struct Plan {
    known: BTreeMap<usize, Element>,
    tree: Option<usize>,
    levels: Levels,
}

impl Plan {
    pub fn knowing(found: &BTreeMap<usize, (String, usize)>) -> Self {
        let number = |own: &(String, usize)| Element::new("w:numPr").holding(counted("w:ilvl", own.1 as i64)).holding(valued("w:numId", &own.0));
        Self { known: found.iter().map(|(level, own)| (*level, number(own))).collect(), ..Self::default() }
    }
}

struct Token<'a> {
    text: &'a str,
    from: usize,
}

fn tokens(label: &str) -> Vec<Token<'_>> {
    let mut out = Vec::new();
    let mut from = None;
    for (at, letter) in label.char_indices().chain([(label.len(), ' ')]) {
        match (letter.is_alphanumeric(), from) {
            (true, None) => from = Some(at),
            (false, Some(start)) => {
                out.push(Token { text: &label[start..at], from: start });
                from = None;
            }
            _ => {}
        }
    }
    out
}

fn guess(token: &str, expected: i64) -> Option<(&'static str, i64)> {
    if let Some(value) = token_value("decimal", token) {
        return Some(("decimal", value));
    }
    if !token.is_ascii() {
        return None;
    }
    let found: Vec<(&'static str, i64)> = GUESSES.into_iter().filter_map(|format| Some((format, token_value(format, token)?))).collect();
    found.iter().find(|entry| entry.1 == expected).or_else(|| found.first()).copied()
}

fn level(format: &'static str, text: String, start: i64) -> Level {
    Level { format, text, legal: false, start, left: 0, first: 0, spaced: true }
}

impl Writer<'_> {
    fn read_label(&self, label: &str, at: usize) -> (Level, i64) {
        let literal = || (level("none", label.replace('%', "﹪"), 1), 1);
        let tokens = tokens(label);
        let Some((last, before)) = tokens.split_last() else { return literal() };
        let tree = self.headings.tree.map(|tree| self.numbers.tree(tree));
        let Some((format, value)) = guess(last.text, tree.map_or(1, |tree| tree.next(0, at))) else { return literal() };
        let shown = |level: usize| {
            let known = self.headings.levels.get(&level)?;
            Some(number_text(css_format(known.format), tree?.count(level)?))
        };
        let mut text = format!("%{}{}", at + 1, &label[last.from + last.text.len()..]);
        let mut end = last.from;
        for (up, token) in before.iter().rev().enumerate() {
            let Some(outer) = (at).checked_sub(up + 1).filter(|outer| shown(*outer).as_deref() == Some(token.text)) else { break };
            text = format!("%{}{}{text}", outer + 1, &label[token.from + token.text.len()..end]);
            end = token.from;
        }
        (level(format, format!("{}{text}", &label[..end]), 1), value)
    }

    pub fn heading_number(&mut self, attrs: Attrs<'_>) -> Option<Element> {
        let label = attrs.shown("numberLabel").map(str::trim).filter(|label| !label.is_empty())?;
        let at = attrs.given("level").unwrap_or(1.0).clamp(1.0, HEADINGS) as usize - 1;
        if let Some(known) = self.headings.known.get(&(at + 1)) {
            return Some(known.clone());
        }
        let (own, value) = self.read_label(label, at);
        self.headings.levels.insert(at, own);
        let tree = *self.headings.tree.get_or_insert_with(|| self.numbers.plant());
        let chain: Levels = self.headings.levels.range(..=at).map(|(at, level)| (*at, level.clone())).collect();
        let variant = self.numbers.select(tree, &chain, value);
        Some(self.numbers.advance(Number { tree, variant, level: at }))
    }
}
