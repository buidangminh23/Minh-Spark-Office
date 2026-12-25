use crate::markers::roman;
use std::collections::BTreeMap;
use std::ops::Range;

pub type Counts = BTreeMap<usize, usize>;
pub type Levels = BTreeMap<usize, Level>;

const LARGEST_VALUE: usize = 1000;
const ALPHABET: usize = 26;
const NUMERALS: &str = "IVXLCDM";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Decimal,
    Padded,
    LowerLetter,
    UpperLetter,
    LowerRoman,
    UpperRoman,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part {
    Words(String),
    Number(usize),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Level {
    pub format: Format,
    pub parts: Vec<Part>,
    pub legal: bool,
}

fn repeated(value: usize, first: u8) -> String {
    let letter = char::from(first + ((value - 1) % ALPHABET) as u8);
    std::iter::repeat_n(letter, value.div_ceil(ALPHABET)).collect()
}

impl Format {
    fn of(token: &str) -> Self {
        let upper = token.chars().all(|letter| letter.is_ascii_uppercase());
        if token.starts_with(|letter: char| letter.is_ascii_digit()) {
            return if token.len() == 2 && token.starts_with('0') { Self::Padded } else { Self::Decimal };
        }
        match (token.len() > 1 || token.eq_ignore_ascii_case("i"), upper) {
            (true, true) => Self::UpperRoman,
            (true, false) => Self::LowerRoman,
            (false, true) => Self::UpperLetter,
            (false, false) => Self::LowerLetter,
        }
    }

    pub fn text(self, value: usize) -> String {
        match self {
            Self::Decimal => value.to_string(),
            Self::Padded => format!("{value:02}"),
            _ if value == 0 => value.to_string(),
            Self::LowerLetter => repeated(value, b'a'),
            Self::UpperLetter => repeated(value, b'A'),
            Self::LowerRoman => roman(value),
            Self::UpperRoman => roman(value).to_uppercase(),
        }
    }

    fn value(self, token: &str) -> Option<usize> {
        if !token.is_empty() && token.bytes().all(|letter| letter.is_ascii_digit()) {
            return token.parse().ok();
        }
        (1..=LARGEST_VALUE).find(|value| self.text(*value) == token)
    }
}

fn tokens(label: &str) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    let mut start = 0;
    for word in label.split_inclusive(|letter: char| !letter.is_alphanumeric()) {
        let bare = word.trim_end_matches(|letter: char| !letter.is_alphanumeric());
        let numeral = |set: &str| bare.chars().all(|letter| set.contains(letter));
        let single = bare.len() == 1 && bare.is_ascii();
        if !bare.is_empty() && (numeral(NUMERALS) || numeral(&NUMERALS.to_lowercase()) || single) {
            found.push(start..start + bare.len());
        } else {
            found.extend(digits(bare).map(|range| start + range.start..start + range.end));
        }
        start += word.len();
    }
    found
}

fn digits(word: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    let bytes = word.as_bytes();
    let starts = (0..bytes.len()).filter(|at| bytes[*at].is_ascii_digit() && (*at == 0 || !bytes[at - 1].is_ascii_digit()));
    starts.map(|start| start..start + bytes[start..].iter().take_while(|byte| byte.is_ascii_digit()).count())
}

pub fn has_number(label: &str) -> bool {
    infer(label, 0, &Levels::new(), &Counts::new()).is_some()
}

pub fn infer(label: &str, level: usize, levels: &Levels, counts: &Counts) -> Option<Level> {
    let mut left = tokens(label);
    let own = left.pop().filter(|_| !label.contains('%'))?;
    let format = Format::of(&label[own.clone()]);
    format.value(&label[own.clone()])?;
    let mut parts = vec![Part::Number(level), Part::Words(label[own.end..].to_owned())];
    let mut end = own.start;
    let mut legal = false;
    for parent in (0..level).rev() {
        let Some(token) = left.pop() else { break };
        if counts.get(&parent).is_none_or(|count| label[token.clone()] != count.to_string()) {
            break;
        }
        parts.splice(0..0, [Part::Number(parent), Part::Words(label[token.end..end].to_owned())]);
        end = token.start;
        legal |= levels.get(&parent).is_none_or(|level| level.format != Format::Decimal);
    }
    parts.insert(0, Part::Words(label[..end].to_owned()));
    Some(Level { format, parts, legal })
}

pub fn label(levels: &Levels, level: usize, counts: &Counts) -> String {
    let Some(own) = levels.get(&level) else { return String::new() };
    own.parts.iter().map(|part| match part {
        Part::Words(words) => words.clone(),
        Part::Number(at) => {
            let format = levels.get(at).filter(|_| !own.legal).map_or(Format::Decimal, |level| level.format);
            format.text(counts.get(at).copied().unwrap_or(1))
        }
    }).collect()
}

pub fn value_in(text: &str, level: usize, levels: &Levels, counts: &Counts) -> Option<usize> {
    let own = levels.get(&level)?;
    let at = own.parts.iter().position(|part| *part == Part::Number(level))?;
    if own.parts.iter().any(|part| matches!(part, Part::Number(other) if *other != level && !counts.contains_key(other))) {
        return None;
    }
    let side = |parts: &[Part]| {
        let mut around = levels.clone();
        around.insert(level, Level { parts: parts.to_vec(), ..own.clone() });
        label(&around, level, counts)
    };
    let token = text.strip_prefix(&side(&own.parts[..at]))?.strip_suffix(&side(&own.parts[at + 1..]))?;
    let value = own.format.value(token)?;
    let mut shown = counts.clone();
    shown.insert(level, value);
    (label(levels, level, &shown) == text).then_some(value)
}
