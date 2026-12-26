pub const MAX_ROWS: u32 = 1_048_576;
pub const MAX_COLUMNS: u32 = 16_384;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    pub top: u32,
    pub left: u32,
    pub bottom: u32,
    pub right: u32,
}

pub fn column_index(letters: &str) -> Option<u32> {
    let total = letters.bytes().try_fold(0u32, |total, letter| letter.is_ascii_alphabetic().then(|| total * 26 + u32::from(letter.to_ascii_uppercase() - b'A') + 1).filter(|total| *total <= MAX_COLUMNS))?;
    total.checked_sub(1)
}

pub fn column_name(index: u32) -> String {
    let mut letters = Vec::new();
    let mut left = index + 1;
    while left > 0 {
        letters.push(b'A' + ((left - 1) % 26) as u8);
        left = (left - 1) / 26;
    }
    letters.iter().rev().map(|&letter| char::from(letter)).collect()
}

pub fn cell(text: &str) -> Option<(u32, u32)> {
    let digits = text.find(|letter: char| letter.is_ascii_digit())?;
    let row: u32 = text[digits..].parse().ok().filter(|row| (1..=MAX_ROWS).contains(row))?;
    Some((row - 1, column_index(&text[..digits])?))
}

impl Area {
    pub fn parse(text: &str) -> Option<Self> {
        let (first, last) = text.split_once(':').unwrap_or((text, text));
        let ((top, left), (bottom, right)) = (cell(first)?, cell(last)?);
        Some(Self { top: top.min(bottom), left: left.min(right), bottom: top.max(bottom), right: left.max(right) })
    }

    pub fn is_single(&self) -> bool {
        self.top == self.bottom && self.left == self.right
    }
}
