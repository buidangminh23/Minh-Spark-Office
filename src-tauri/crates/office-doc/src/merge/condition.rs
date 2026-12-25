use super::names::fold;
use super::recipients::Recipients;
use super::word;
use chrono::NaiveDate;
use serde_json::{json, Value as Json};
use std::cmp::Ordering;

const MONEY: [&str; 9] = ["vnđ", "vnd", "usd", "eur", "đồng", "₫", "đ", "$", "€"];
const PERCENT: &str = "%";
const LONG_UNIT: &str = "đồng";
const GROUP: usize = 3;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Comparison {
    #[default]
    Equal,
    Different,
    Less,
    More,
    AtMost,
    AtLeast,
    Contains,
    Empty,
    Filled,
}

impl Comparison {
    pub const ALL: [(Self, &'static str, &'static str); 9] = [
        (Self::Equal, "eq", "Bằng"),
        (Self::Different, "ne", "Khác"),
        (Self::Less, "lt", "Nhỏ hơn"),
        (Self::More, "gt", "Lớn hơn"),
        (Self::AtMost, "le", "Nhỏ hơn hoặc bằng"),
        (Self::AtLeast, "ge", "Lớn hơn hoặc bằng"),
        (Self::Contains, "contains", "Có chứa"),
        (Self::Empty, "empty", "Để trống"),
        (Self::Filled, "filled", "Có dữ liệu"),
    ];

    fn parse(id: &str) -> Self {
        Self::ALL.iter().find(|entry| entry.1 == id).map_or(Self::AtLeast, |entry| entry.0)
    }

    pub fn id(self) -> &'static str {
        Self::ALL.iter().find(|entry| entry.0 == self).map_or("", |entry| entry.1)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Condition {
    pub field: String,
    pub op: Comparison,
    pub value: String,
}

pub fn collated(text: &str, by_number: bool) -> Vec<(u8, f64)> {
    let mut parts: Vec<(u8, f64)> = Vec::new();
    let mut in_number = false;
    for letter in fold(text).chars() {
        let digit = letter.to_digit(10).map(f64::from);
        match (digit, parts.last_mut()) {
            (Some(digit), Some(last)) if in_number && by_number => last.1 = last.1 * 10.0 + digit,
            (Some(digit), _) => parts.push((1, digit)),
            (None, _) => parts.push((if letter.is_alphanumeric() { 2 } else { 0 }, f64::from(u32::from(letter)))),
        }
        in_number = digit.is_some();
    }
    parts
}

fn is_thousands(text: &str) -> bool {
    let digits = text.strip_prefix(['-', '+']).unwrap_or(text);
    let Some((whole, share)) = digits.split_once('.') else { return false };
    let all_digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    (1..=GROUP).contains(&whole.len()) && !whole.starts_with('0') && share.len() == GROUP && all_digits(whole) && all_digits(share)
}

fn decimal_mark(text: &str) -> Option<char> {
    let (dots, commas) = (text.matches('.').count(), text.matches(',').count());
    match (dots, commas) {
        (0, 1) => Some(','),
        (1, 0) if !is_thousands(text) => Some('.'),
        (0, _) | (_, 0) => None,
        _ => Some(if text.rfind('.') > text.rfind(',') { '.' } else { ',' }),
    }
}

fn number_of(text: &str) -> Option<f64> {
    let tight: String = text.chars().filter(|letter| !letter.is_whitespace()).flat_map(char::to_lowercase).collect();
    let bare = MONEY.iter().filter(|unit| **unit != LONG_UNIT).find_map(|unit| tight.strip_prefix(unit)).unwrap_or(&tight);
    let bare = MONEY.iter().chain(&[PERCENT]).find_map(|unit| bare.strip_suffix(unit)).unwrap_or(bare);
    let plain = match decimal_mark(bare) {
        Some('.') => bare.replace(',', ""),
        Some(_) => bare.replace('.', "").replace(',', "."),
        None => bare.replace(['.', ','], ""),
    };
    let is_number = plain.starts_with(|letter: char| letter.is_ascii_digit() || matches!(letter, '.' | '-' | '+')) && plain.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b'-' | b'+' | b'e'));
    is_number.then(|| plain.parse().ok()).flatten()
}

fn date_of(text: &str) -> Option<NaiveDate> {
    let text = text.trim();
    let part = |text: &str, sizes: std::ops::RangeInclusive<usize>| text.parse::<u32>().ok().filter(|_| sizes.contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit()));
    let parts: Vec<&str> = text.splitn(3, ['/', '.', '-']).collect();
    let [first, second, third] = parts[..] else { return None };
    if let (Some(day), Some(month), Some(year)) = (part(first, 1..=2), part(second, 1..=2), part(third, 4..=4)) {
        return NaiveDate::from_ymd_opt(year as i32, month, day);
    }
    let day = third.split(|letter: char| letter == 'T' || letter.is_whitespace()).next()?;
    let is_iso = text[first.len()..].starts_with('-') && text[first.len() + 1 + second.len()..].starts_with('-');
    is_iso.then_some(())?;
    NaiveDate::from_ymd_opt(part(first, 4..=4)? as i32, part(second, 1..=2)?, part(day, 1..=2)?)
}

fn order(left: &str, right: &str) -> Ordering {
    if let (Some(left), Some(right)) = (date_of(left), date_of(right)) {
        return left.cmp(&right);
    }
    if let (Some(left), Some(right)) = (number_of(left), number_of(right)) {
        return left.total_cmp(&right);
    }
    collated(left, false).partial_cmp(&collated(right, false)).unwrap_or(Ordering::Equal)
}

impl Condition {
    pub fn read(options: &Json) -> Self {
        Self { field: word(options, "field", ""), op: Comparison::parse(&word(options, "op", "eq")), value: word(options, "value", "") }
    }

    pub fn options(&self) -> Json {
        json!({ "field": self.field, "op": self.op.id(), "value": self.value })
    }

    pub fn holds(&self, list: &Recipients, row: Option<usize>) -> bool {
        let (left, right) = (list.value(row, &self.field).trim(), self.value.trim());
        match self.op {
            Comparison::Empty => left.is_empty(),
            Comparison::Filled => !left.is_empty(),
            Comparison::Contains => fold(left).contains(&fold(right)),
            Comparison::Equal => order(left, right).is_eq(),
            Comparison::Different => order(left, right).is_ne(),
            Comparison::Less => order(left, right).is_lt(),
            Comparison::More => order(left, right).is_gt(),
            Comparison::AtMost => order(left, right).is_le(),
            Comparison::AtLeast => order(left, right).is_ge(),
        }
    }
}
