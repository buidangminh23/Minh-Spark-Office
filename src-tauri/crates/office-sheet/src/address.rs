use serde::{Deserialize, Serialize};
use std::fmt::Write;

pub const MAX_ROWS: u32 = 1_048_576;
pub const MAX_COLUMNS: u32 = 16_384;
const LETTERS: u32 = 26;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    #[serde(rename = "startRow")]
    pub top: u32,
    #[serde(rename = "startColumn")]
    pub left: u32,
    #[serde(rename = "endRow")]
    pub bottom: u32,
    #[serde(rename = "endColumn")]
    pub right: u32,
}

impl Area {
    pub fn new(row: u32, column: u32, other_row: u32, other_column: u32) -> Self {
        Self { top: row.min(other_row), left: column.min(other_column), bottom: row.max(other_row), right: column.max(other_column) }
    }

    pub fn cell(row: u32, column: u32) -> Self {
        Self::new(row, column, row, column)
    }

    pub fn contains(&self, row: u32, column: u32) -> bool {
        (self.top..=self.bottom).contains(&row) && (self.left..=self.right).contains(&column)
    }

    pub fn touches(&self, other: &Self) -> bool {
        self.top <= other.bottom && other.top <= self.bottom && self.left <= other.right && other.left <= self.right
    }

    pub fn union(&self, other: &Self) -> Self {
        Self { top: self.top.min(other.top), left: self.left.min(other.left), bottom: self.bottom.max(other.bottom), right: self.right.max(other.right) }
    }

    pub fn rows(&self) -> u32 {
        self.bottom - self.top + 1
    }

    pub fn columns(&self) -> u32 {
        self.right - self.left + 1
    }

    pub fn is_single(&self) -> bool {
        self.top == self.bottom && self.left == self.right
    }

    pub fn cells(self) -> impl Iterator<Item = (u32, u32)> {
        (self.top..=self.bottom).flat_map(move |row| (self.left..=self.right).map(move |column| (row, column)))
    }

    pub fn label(&self) -> String {
        let first = cell_name(self.top, self.left);
        if self.is_single() { first } else { format!("{first}:{}", cell_name(self.bottom, self.right)) }
    }

    pub fn parse(text: &str) -> Option<Self> {
        let clean = text.trim().replace('$', "");
        let (first, last) = clean.split_once(':').unwrap_or((&clean, &clean));
        let (row, column) = parse_cell(first)?;
        let (other_row, other_column) = parse_cell(last)?;
        Some(Self::new(row, column, other_row, other_column))
    }
}

pub fn column_name(column: u32) -> String {
    let mut name = Vec::new();
    let mut rest = column + 1;
    while rest > 0 {
        rest -= 1;
        name.push(b'A' + (rest % LETTERS) as u8);
        rest /= LETTERS;
    }
    name.iter().rev().map(|&letter| char::from(letter)).collect()
}

pub fn cell_name(row: u32, column: u32) -> String {
    let mut name = column_name(column);
    let _ = write!(name, "{}", row + 1);
    name
}

pub fn parse_column(letters: &str) -> Option<u32> {
    if letters.is_empty() || letters.len() > 3 {
        return None;
    }
    let number = letters.bytes().try_fold(0, |total, letter| letter.is_ascii_alphabetic().then(|| total * LETTERS + u32::from(letter.to_ascii_uppercase() - b'A') + 1))?;
    (number <= MAX_COLUMNS).then(|| number - 1)
}

pub fn parse_cell(name: &str) -> Option<(u32, u32)> {
    let digits = name.find(|letter: char| letter.is_ascii_digit())?;
    let row: u32 = name[digits..].parse().ok()?;
    Some(((1..=MAX_ROWS).contains(&row).then(|| row - 1)?, parse_column(&name[..digits])?))
}
