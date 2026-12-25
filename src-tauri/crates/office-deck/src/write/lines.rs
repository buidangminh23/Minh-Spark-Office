use super::ranges::{Ranges, Units};
use crate::js::{Lookup, Object};
use serde_json::Value;
use std::collections::BTreeMap;

const MAX_LEVEL: usize = 8;
const MAX_LABEL: usize = 8;
const MAX_NUMBER: u64 = 32_767;
const MAX_DIGITS: usize = 4;
const BULLET_STEP: f64 = 18.0;
const NUMBER_STEP: f64 = 24.0;
const PLAIN_NUMBERS: &str = "arabicPeriod";
const DOT: char = '•';
const SIGNS: [(&str, char); 4] = [("circle", '○'), ("square", '■'), ("check", '✔'), ("arrow", '➤')];
const NUMBERS: [(&str, &str); 5] = [("1)", "arabicParenR"), ("I.", "romanUcPeriod"), ("A.", "alphaUcPeriod"), ("a)", "alphaLcParenR"), ("i.", "romanLcPeriod")];

#[derive(Clone, Debug, PartialEq)]
pub enum Marker {
    Sign(char),
    Number { style: String, start: u64 },
}

impl Marker {
    pub fn step(&self) -> f64 {
        match self {
            Self::Sign(_) => BULLET_STEP,
            Self::Number { .. } => NUMBER_STEP,
        }
    }
}

pub struct Line<'a> {
    pub from: usize,
    pub to: usize,
    pub marker: Option<Marker>,
    pub level: usize,
    pub format: Option<&'a Object>,
}

struct Numbered {
    start: u64,
    skip: usize,
    level: usize,
}

struct Run {
    start: u64,
    next: u64,
    lines: Vec<(usize, usize)>,
}

fn formats<'a>(units: &Units, element: &'a Object) -> BTreeMap<usize, &'a Object> {
    let mut found = BTreeMap::new();
    if element.filled("field").is_some() {
        return found;
    }
    for paragraph in element.list("textParagraphs").iter().filter_map(Value::as_object) {
        let Some((from, to)) = units.range(paragraph) else { continue };
        let breaks = |at: usize| units.slice(at, at + 1) == "\n";
        if (from > 0 && !breaks(from - 1)) || (to < units.len() && !breaks(to)) {
            continue;
        }
        let mut start = from;
        for line in paragraph.text("text").unwrap_or_default().split('\n') {
            found.insert(start, paragraph);
            start += crate::js::utf16_len(line) + 1;
        }
    }
    found
}

fn spaces(line: &str) -> usize {
    line.chars().take_while(|character| character.is_whitespace()).count()
}

fn typed_number(line: &str) -> Option<(u64, usize)> {
    let lead = spaces(line);
    let rest = line.trim_start();
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let number = rest.get(..digits).filter(|_| (1..=MAX_DIGITS).contains(&digits))?.parse().ok()?;
    rest[digits..].starts_with(". ").then_some((number, lead + digits + 2))
}

fn numbered_lines(lines: &[&str]) -> BTreeMap<usize, Numbered> {
    let mut found = BTreeMap::new();
    let mut runs: BTreeMap<usize, Run> = BTreeMap::new();
    let mut close = |level: usize, run: Run| {
        if run.lines.len() > 1 {
            found.extend(run.lines.into_iter().map(|(index, skip)| (index, Numbered { start: run.start, skip, level })));
        }
    };
    for (index, line) in lines.iter().enumerate() {
        let number = typed_number(line);
        let level = (spaces(line) / 2).min(MAX_LEVEL);
        for (open, run) in runs.split_off(&level) {
            if open == level && number.is_some_and(|(value, _)| value == run.next) {
                runs.insert(open, run);
            } else {
                close(open, run);
            }
        }
        let Some((value, skip)) = number else { continue };
        let run = runs.entry(level).or_insert(Run { start: value, next: value, lines: Vec::new() });
        run.lines.push((index, skip));
        run.next += 1;
    }
    for (level, run) in runs {
        close(level, run);
    }
    found
}

fn label_length(line: &str) -> Option<usize> {
    let lead = spaces(line);
    let mut rest = line.trim_start().chars().peekable();
    let mut length = lead + usize::from(rest.next_if_eq(&'(').is_some());
    let mut signs = 0;
    while signs < MAX_LABEL && rest.next_if(|character| character.is_alphanumeric()).is_some() {
        signs += 1;
    }
    length += signs + usize::from(rest.next_if(|character| matches!(character, '.' | ')')).is_some());
    (signs > 0 && rest.next().is_some_and(char::is_whitespace)).then_some(length + 1)
}

fn list_marker(element: &Object) -> Marker {
    let style = element.text("bulletStyle").unwrap_or_default();
    if style == "number" {
        let format = element.text("fieldFormat").unwrap_or_default();
        let style = NUMBERS.iter().find(|(name, _)| *name == format).map_or(PLAIN_NUMBERS, |(_, style)| style);
        return Marker::Number { style: style.to_owned(), start: 1 };
    }
    Marker::Sign(SIGNS.iter().find(|(name, _)| *name == style).map_or(DOT, |(_, sign)| *sign))
}

fn number_format(format: &Object) -> Option<(&str, u64)> {
    let number = format.part("number")?;
    let style = number.text("type").filter(|name| (1..=40).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_alphanumeric()))?;
    Some((style, number.get("start")?.as_u64().filter(|start| (1..=MAX_NUMBER).contains(start))?))
}

fn own_level(format: Option<&Object>) -> usize {
    format.and_then(|format| format.get("indentLevel")?.as_u64()).filter(|level| *level <= MAX_LEVEL as u64).unwrap_or(0) as usize
}

struct Marked {
    skip: usize,
    marker: Marker,
    level: usize,
}

fn marked(line: &str, format: Option<&Object>, typed: Option<&Numbered>, element: &Object) -> Option<Marked> {
    let level = (spaces(line) / 2).min(MAX_LEVEL);
    if let Some(rest) = line.trim_start().strip_prefix(DOT) {
        let sign = format.and_then(|format| format.text("bullet")).and_then(|bullet| bullet.chars().next()).unwrap_or(DOT);
        let gap = usize::from(rest.starts_with(char::is_whitespace));
        return Some(Marked { skip: spaces(line) + 1 + gap, marker: Marker::Sign(sign), level });
    }
    if let Some(((style, start), skip)) = format.and_then(number_format).zip(label_length(line)) {
        return Some(Marked { skip, marker: Marker::Number { style: style.to_owned(), start }, level });
    }
    if let Some(typed) = typed {
        return Some(Marked { skip: typed.skip, marker: Marker::Number { style: PLAIN_NUMBERS.to_owned(), start: typed.start }, level: typed.level });
    }
    if !element.flag("isBullet") || line.trim().is_empty() {
        return None;
    }
    let level = format.and_then(|format| format.get("indentLevel")?.as_u64()).or_else(|| element.get("indentLevel")?.as_u64()).unwrap_or(0);
    Some(Marked { skip: 0, marker: list_marker(element), level: level.min(MAX_LEVEL as u64) as usize })
}

pub fn read<'a>(text: &str, element: &'a Object, ranges: &Ranges) -> Vec<Line<'a>> {
    let lines: Vec<&str> = text.split('\n').collect();
    let typed = if element.flag("isBullet") { BTreeMap::new() } else { numbered_lines(&lines) };
    let formats = formats(ranges.units(), element);
    let mut offset = 0;
    lines.iter().enumerate().map(|(index, line)| {
        let (from, to) = (offset, offset + crate::js::utf16_len(line));
        offset = to + 1;
        let format = formats.get(&from).copied();
        match marked(line, format, typed.get(&index), element) {
            Some(Marked { skip, marker, level }) => Line { from: (from + skip).min(to), to, marker: Some(marker), level, format },
            None => Line { from, to, marker: None, level: own_level(format), format },
        }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn markers(text: &str, element: Value) -> Vec<(String, Option<Marker>, usize)> {
        let element = element.as_object().expect("object").clone();
        let ranges = Ranges::new(text, &element);
        read(text, &element, &ranges).into_iter().map(|line| (ranges.units().slice(line.from, line.to).to_owned(), line.marker, line.level)).collect()
    }

    #[test]
    fn typed_lists_become_real_lists() {
        let number = |start| Some(Marker::Number { style: "arabicPeriod".to_owned(), start });
        let found = markers("Mục\n3. ba\n4. bốn\n  • con\n9. lẻ", json!({}));
        let expected = [("Mục", None, 0), ("ba", number(3), 0), ("bốn", number(3), 0), ("con", Some(Marker::Sign('•')), 1), ("9. lẻ", None, 0)];
        assert_eq!(found, expected.map(|(text, marker, level)| (text.to_owned(), marker, level)));
    }

    #[test]
    fn list_style_and_labels_follow_the_element() {
        let found = markers("a\n\nb", json!({"isBullet": true, "bulletStyle": "number", "fieldFormat": "I."}));
        assert_eq!(found[0].1, Some(Marker::Number { style: "romanUcPeriod".to_owned(), start: 1 }));
        assert_eq!(found[1].1, None);
        let found = markers("(iv) x", json!({"textParagraphs": [{"start": 0, "text": "(iv) x", "number": {"type": "romanLcParenBoth", "start": 4}}]}));
        assert_eq!(found[0], ("x".to_owned(), Some(Marker::Number { style: "romanLcParenBoth".to_owned(), start: 4 }), 0));
    }
}
