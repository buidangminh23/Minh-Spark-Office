use crate::art::Art;
use crate::effects::Shadow;
use crate::flow::Flow;
use crate::inline::{Inline, Piece};
use crate::look::{run_look, BlockLook, Letters, RunLook, Script, SMALL_CAPS};
use crate::shown::{Swap, Swaps};
use crate::units::Underline;
use office_paint::{Color, Hole, Span, TextStyle};
use std::ops::Range;

pub const HIDDEN: Color = Color::BLACK.with_alpha(0);

pub struct Styled {
    pub range: Range<usize>,
    pub text: TextStyle,
    pub script: Script,
    pub shadows: Vec<Shadow>,
}

#[derive(Default)]
pub struct Prepared {
    pub text: String,
    pub runs: Vec<Styled>,
    pub washes: Vec<(Range<usize>, Color)>,
    pub swaps: Swaps,
    pub spacing: Vec<(Range<usize>, f32)>,
    pub holes: Vec<Hole>,
    pub arts: Vec<Art>,
    pub underlines: Vec<Underline>,
}

pub(crate) fn same_size(letter: char, mut other: impl Iterator<Item = char>) -> char {
    match (other.next(), other.next()) {
        (Some(only), None) if only.len_utf8() == letter.len_utf8() => only,
        _ => letter,
    }
}

pub fn upper(text: &str) -> String {
    text.chars().map(|letter| same_size(letter, letter.to_uppercase())).collect()
}

fn lower(text: &str) -> String {
    text.chars().map(|letter| same_size(letter, letter.to_lowercase())).collect()
}

fn title(text: &str) -> String {
    let mut inside = false;
    let raise = |letter: char| {
        let first = !std::mem::replace(&mut inside, letter.is_alphanumeric());
        if first { same_size(letter, letter.to_uppercase()) } else { letter }
    };
    text.chars().map(raise).collect()
}

fn written(words: &str, look: &RunLook) -> String {
    match look.letters {
        _ if look.caps || look.small => upper(words),
        Letters::Lower => lower(words),
        Letters::Title => title(words),
        Letters::Typed => words.to_owned(),
    }
}

fn letter_cases(text: &str) -> Vec<(Range<usize>, bool)> {
    let mut parts: Vec<(Range<usize>, bool)> = Vec::new();
    for (at, letter) in text.char_indices() {
        let end = at + letter.len_utf8();
        let small = letter.is_lowercase();
        match parts.last_mut().filter(|part| part.1 == small) {
            Some(part) => part.0.end = end,
            None => parts.push((at..end, small)),
        }
    }
    parts
}

impl Prepared {
    fn style(&mut self, range: Range<usize>, look: &RunLook, text: TextStyle) {
        self.runs.push(Styled { range, text, script: look.script, shadows: look.shadows.clone() });
    }

    pub fn words(&mut self, words: &str, look: &RunLook) {
        let start = self.text.len();
        self.text.push_str(&written(words, look).replace('\t', " "));
        let whole = start..self.text.len();
        if look.spacing != 0.0 {
            self.spacing.push((whole.clone(), look.spacing));
        }
        if let Some(wash) = look.wash {
            self.washes.push((whole.clone(), wash));
        }
        if let Some((style, color)) = look.underline {
            self.underlines.push(Underline { range: whole.clone(), style, color: color.unwrap_or(look.text.color) });
        }
        self.style(whole, look, look.text.clone());
    }

    fn cased(&mut self, words: &str, look: &RunLook) {
        for (range, small) in letter_cases(words) {
            let size = if small { look.text.size * SMALL_CAPS } else { look.text.size };
            let own = RunLook { text: TextStyle { size, ..look.text.clone() }, ..look.clone() };
            self.words(&words[range], &own);
        }
    }

    pub fn source(&mut self, words: &str, look: &RunLook) {
        if look.small && !look.caps { self.cased(words, look) } else { self.words(words, look) }
    }

    pub fn swap(&mut self, (at, len): (usize, usize), words: &str, look: &RunLook) {
        self.swaps.add(Swap { at, len, shown: words.len() });
        if !words.is_empty() {
            self.words(words, look);
        }
    }

    pub fn spans(&self, style: impl Fn(&Styled) -> Option<TextStyle>) -> Vec<Span> {
        let hidden = |run: &Styled| TextStyle { color: HIDDEN, underline: false, strike: false, ..run.text.clone() };
        self.runs.iter().map(|run| Span { range: run.range.clone(), style: style(run).unwrap_or_else(|| hidden(run)) }).collect()
    }

    pub fn shadows(&self) -> Vec<Shadow> {
        let mut found: Vec<Shadow> = Vec::new();
        for shadow in self.runs.iter().flat_map(|run| &run.shadows) {
            if !found.contains(shadow) {
                found.push(*shadow);
            }
        }
        found
    }
}

impl Flow<'_> {
    pub fn prepare(&mut self, inline: &Inline, look: &BlockLook, (range, room): (&Range<usize>, f32)) -> Prepared {
        let mut ready = Prepared::default();
        if let Some(label) = look.label.as_ref().filter(|_| range.start == 0) {
            ready.swap((0, 0), label, &RunLook { caps: look.caps, ..RunLook::plain(&look.text) });
        }
        for (at, run) in inline.ranges() {
            let (start, end) = (at.start.max(range.start), at.end.min(range.end));
            if start >= end {
                continue;
            }
            let mut styled = run_look(&look.text, &run.marks);
            styled.caps |= look.caps;
            styled.review(&run.marks, &self.tools.sheet.tints);
            match &run.piece {
                Piece::Atom(atom) => self.atom(&mut ready, (start - range.start, start, room), atom, &styled),
                Piece::Image(_) => ready.swap((start - range.start, end - start), "", &styled),
                _ => ready.source(&inline.text[start..end], &styled),
            }
        }
        ready
    }
}
