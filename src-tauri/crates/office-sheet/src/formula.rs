use crate::address::{column_name, parse_column, Area, MAX_COLUMNS, MAX_ROWS};
use std::ops::Range;

pub const REF_ERROR: &str = "#REF!";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub index: u32,
    pub absolute: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Corner {
    pub row: Option<Point>,
    pub column: Option<Point>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reference {
    pub sheet: Option<String>,
    pub start: Corner,
    pub end: Option<Corner>,
    pub text: Range<usize>,
    pub from: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    Rows,
    Columns,
}

impl Axis {
    fn limit(self) -> u32 {
        match self {
            Self::Rows => MAX_ROWS,
            Self::Columns => MAX_COLUMNS,
        }
    }
}

impl Corner {
    fn point(&mut self, axis: Axis) -> Option<&mut Point> {
        match axis {
            Axis::Rows => self.row.as_mut(),
            Axis::Columns => self.column.as_mut(),
        }
    }

    fn write(&self, output: &mut String) {
        let mark = |point: Point| if point.absolute { "$" } else { "" };
        if let Some(column) = self.column {
            output.push_str(mark(column));
            output.push_str(&column_name(column.index));
        }
        if let Some(row) = self.row {
            output.push_str(mark(row));
            output.push_str(&(row.index + 1).to_string());
        }
    }
}

impl Reference {
    fn write(&self, output: &mut String) {
        self.start.write(output);
        if let Some(end) = &self.end {
            output.push(':');
            end.write(output);
        }
    }
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'$' | b'\\') || !byte.is_ascii()
}

fn quoted_end(bytes: &[u8], start: usize) -> usize {
    let quote = bytes[start];
    let mut index = start + 1;
    while index < bytes.len() {
        if bytes[index] == quote {
            if bytes.get(index + 1) != Some(&quote) {
                return index + 1;
            }
            index += 1;
        }
        index += 1;
    }
    bytes.len()
}

fn bracket_end(bytes: &[u8], start: usize) -> usize {
    let mut depth = 0;
    for (index, byte) in bytes.iter().enumerate().skip(start) {
        match byte {
            b'[' => depth += 1,
            b']' if depth == 1 => return index + 1,
            b']' => depth -= 1,
            _ => {}
        }
    }
    bytes.len()
}

fn word_end(bytes: &[u8], start: usize) -> usize {
    (start..bytes.len()).find(|&index| !is_word(bytes[index])).unwrap_or(bytes.len())
}

fn parse_corner(word: &str) -> Option<Corner> {
    let (column_absolute, rest) = word.strip_prefix('$').map_or((false, word), |rest| (true, rest));
    let letters = rest.find(|letter: char| !letter.is_ascii_alphabetic()).unwrap_or(rest.len());
    let (letters, rest) = rest.split_at(letters);
    if letters.is_empty() {
        return Some(Corner { row: Some(Point { index: parse_row(rest)?, absolute: column_absolute }), column: None });
    }
    let column = Some(Point { index: parse_column(letters)?, absolute: column_absolute });
    if rest.is_empty() {
        return Some(Corner { row: None, column });
    }
    let (absolute, digits) = rest.strip_prefix('$').map_or((false, rest), |digits| (true, digits));
    Some(Corner { row: Some(Point { index: parse_row(digits)?, absolute }), column })
}

fn parse_row(digits: &str) -> Option<u32> {
    if digits.is_empty() || !digits.bytes().all(|digit| digit.is_ascii_digit()) {
        return None;
    }
    let row: u32 = digits.parse().ok()?;
    (1..=MAX_ROWS).contains(&row).then(|| row - 1)
}

fn reference_at(formula: &str, start: usize, end: usize, sheet: Option<String>) -> Option<Reference> {
    let bytes = formula.as_bytes();
    let first = parse_corner(&formula[start..end])?;
    if bytes.get(end) == Some(&b':') {
        let last = word_end(bytes, end + 1);
        let second = parse_corner(&formula[end + 1..last]).filter(|second| second.row.is_some() == first.row.is_some() && second.column.is_some() == first.column.is_some());
        if let (Some(second), false) = (second, matches!(bytes.get(last), Some(b'(' | b'!'))) {
            return Some(Reference { sheet, start: first, end: Some(second), text: start..last, from: start });
        }
    }
    let whole = first.row.is_some() && first.column.is_some() && !matches!(bytes.get(end), Some(b'(' | b'!' | b'['));
    whole.then_some(Reference { sheet, start: first, end: None, text: start..end, from: start })
}

pub fn references(formula: &str) -> Vec<Reference> {
    let bytes = formula.as_bytes();
    let mut found = Vec::new();
    let mut sheet = None;
    let mut from = 0;
    let mut index = 0;
    while index < bytes.len() {
        if sheet.is_none() {
            from = index;
        }
        match bytes[index] {
            b'"' => index = quoted_end(bytes, index),
            b'[' => index = bracket_end(bytes, index),
            b'\'' => {
                let end = quoted_end(bytes, index);
                if bytes.get(end) == Some(&b'!') {
                    sheet = Some(formula[index + 1..end - 1].replace("''", "'"));
                    index = end + 1;
                    continue;
                }
                index = end;
            }
            byte if is_word(byte) => {
                let end = word_end(bytes, index);
                if bytes.get(end) == Some(&b'!') {
                    sheet = Some(formula[index..end].to_owned());
                    index = end + 1;
                    continue;
                }
                match reference_at(formula, index, end, sheet.take()) {
                    Some(reference) => {
                        index = reference.text.end;
                        found.push(Reference { from, ..reference });
                    }
                    None => index = end,
                }
            }
            _ => index += 1,
        }
        sheet = None;
    }
    found
}

fn rewrite(formula: &str, mut change: impl FnMut(&Reference) -> Option<Reference>) -> String {
    let mut output = String::with_capacity(formula.len() + 8);
    let mut copied = 0;
    for reference in references(formula) {
        output.push_str(&formula[copied..reference.text.start]);
        match change(&reference) {
            Some(changed) if changed.start == reference.start && changed.end == reference.end => output.push_str(&formula[reference.text.clone()]),
            Some(changed) => changed.write(&mut output),
            None => output.push_str(REF_ERROR),
        }
        copied = reference.text.end;
    }
    output.push_str(&formula[copied..]);
    output
}

pub fn shifted(formula: &str, rows: i64, columns: i64) -> String {
    if (rows, columns) == (0, 0) {
        return formula.to_owned();
    }
    let slide = |point: Option<Point>, by: i64, limit: u32| -> Option<Option<Point>> {
        let Some(point) = point.filter(|point| !point.absolute) else { return Some(point) };
        let index = u32::try_from(i64::from(point.index) + by).ok().filter(|&index| index < limit)?;
        Some(Some(Point { index, ..point }))
    };
    let corner = |corner: Corner| Some(Corner { row: slide(corner.row, rows, MAX_ROWS)?, column: slide(corner.column, columns, MAX_COLUMNS)? });
    rewrite(formula, |reference| {
        let end = match reference.end {
            Some(end) => Some(corner(end)?),
            None => None,
        };
        Some(Reference { start: corner(reference.start)?, end, ..reference.clone() })
    })
}

#[derive(Clone, Copy, Debug)]
pub struct Structure<'a> {
    pub sheet: &'a str,
    pub axis: Axis,
    pub at: u32,
    pub count: u32,
    pub insert: bool,
}

impl Structure<'_> {
    pub fn moved(&self, index: u32) -> Option<u32> {
        if index < self.at {
            return Some(index);
        }
        if self.insert {
            return Some(index + self.count).filter(|&index| index < self.axis.limit());
        }
        (index >= self.at + self.count).then(|| index - self.count)
    }

    pub fn moved_span(&self, first: u32, last: u32) -> Option<(u32, u32)> {
        if self.insert {
            return Some((self.moved(first)?, self.moved(last).unwrap_or(self.axis.limit() - 1)));
        }
        let end = self.at + self.count;
        let start = if first < self.at { first } else { first.max(end) - self.count };
        let stop = if last < self.at { last } else { last.max(end - 1).checked_sub(self.count)? };
        (start <= stop && !(first >= self.at && last < end)).then_some((start, stop))
    }

    fn apply(&self, reference: &Reference) -> Option<Reference> {
        let mut changed = reference.clone();
        let Some(end) = changed.end.as_mut() else {
            if let Some(point) = changed.start.point(self.axis) {
                point.index = self.moved(point.index)?;
            }
            return Some(changed);
        };
        if let (Some(first), Some(last)) = (changed.start.point(self.axis), end.point(self.axis)) {
            let (low, high) = if first.index <= last.index { (first, last) } else { (last, first) };
            (low.index, high.index) = self.moved_span(low.index, high.index)?;
        }
        Some(changed)
    }

    pub fn rewrite(&self, formula: &str, own_sheet: &str) -> String {
        let target = self.sheet.to_lowercase();
        rewrite(formula, |reference| {
            let sheet = reference.sheet.as_deref().unwrap_or(own_sheet);
            if sheet.to_lowercase() == target { self.apply(reference) } else { Some(reference.clone()) }
        })
    }
}

pub struct Relocation<'a> {
    pub from: &'a str,
    pub area: Area,
    pub to: &'a str,
    pub rows: i64,
    pub columns: i64,
}

fn same_name(first: &str, second: &str) -> bool {
    first == second || first.to_lowercase() == second.to_lowercase()
}

impl Relocation<'_> {
    fn moved(&self, reference: &Reference) -> Option<Reference> {
        let inside = |corner: Corner| corner.row.zip(corner.column).is_some_and(|(row, column)| self.area.contains(row.index, column.index));
        if !inside(reference.start) || !reference.end.is_none_or(inside) {
            return None;
        }
        let slide = |point: Option<Point>, by: i64, limit: u32| {
            let point = point?;
            let index = u32::try_from(i64::from(point.index) + by).ok().filter(|&index| index < limit)?;
            Some(Point { index, ..point })
        };
        let corner = |corner: Corner| Corner { row: slide(corner.row, self.rows, MAX_ROWS), column: slide(corner.column, self.columns, MAX_COLUMNS) };
        Some(Reference { start: corner(reference.start), end: reference.end.map(corner), ..reference.clone() })
    }

    pub fn rewrite(&self, formula: &str, before: &str, after: &str) -> String {
        let mut output = String::with_capacity(formula.len() + 8);
        let mut copied = 0;
        for reference in references(formula) {
            let sheet = reference.sheet.as_deref().unwrap_or(before);
            let moved = if same_name(sheet, self.from) { self.moved(&reference) } else { None };
            let target = if moved.is_some() { self.to } else { sheet };
            if moved.is_none() && (reference.sheet.is_some() || same_name(target, after)) {
                continue;
            }
            output.push_str(&formula[copied..reference.from]);
            if reference.sheet.is_some() || !same_name(target, after) {
                output.push_str(&quoted_sheet(target));
                output.push('!');
            }
            moved.unwrap_or_else(|| reference.clone()).write(&mut output);
            copied = reference.text.end;
        }
        output.push_str(&formula[copied..]);
        output
    }
}

pub fn without_sheet(formula: &str, removed: &str) -> String {
    rewrite(formula, |reference| (!reference.sheet.as_deref().is_some_and(|sheet| same_name(sheet, removed))).then(|| reference.clone()))
}

pub fn quoted_sheet(name: &str) -> String {
    let mut letters = name.chars();
    let plain = letters.next().is_some_and(|first| first.is_ascii_alphabetic() || first == '_') && letters.all(|letter| letter.is_ascii_alphanumeric() || letter == '_');
    let cell_like = parse_corner(name).is_some() || is_row_column_name(name) || name.eq_ignore_ascii_case("true") || name.eq_ignore_ascii_case("false");
    if plain && !cell_like { name.to_owned() } else { format!("'{}'", name.replace('\'', "''")) }
}

fn is_row_column_name(name: &str) -> bool {
    let rest = name.trim_start_matches(['R', 'r']).trim_start_matches(|letter: char| letter.is_ascii_digit());
    name.starts_with(['R', 'r']) && rest.starts_with(['C', 'c']) && rest[1..].bytes().all(|digit| digit.is_ascii_digit())
}

pub fn renamed(formula: &str, old: &str, new: &str) -> String {
    let bytes = formula.as_bytes();
    let old = old.to_lowercase();
    let mut output = String::with_capacity(formula.len() + 8);
    let mut index = 0;
    while index < bytes.len() {
        let end = match bytes[index] {
            b'"' | b'\'' => quoted_end(bytes, index),
            b'[' => bracket_end(bytes, index),
            byte if is_word(byte) => word_end(bytes, index),
            _ => index + 1,
        };
        let token = &formula[index..end];
        let name = token.strip_prefix('\'').and_then(|name| name.strip_suffix('\'')).map_or_else(|| token.to_owned(), |name| name.replace("''", "'"));
        if bytes.get(end) == Some(&b'!') && bytes[index] != b'"' && name.to_lowercase() == old {
            output.push_str(&quoted_sheet(new));
        } else {
            output.push_str(token);
        }
        index = end;
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copying_moves_only_relative_references() {
        assert_eq!(shifted("=A1+$B$2*SUM(C3:D$4)", 1, 2), "=C2+$B$2*SUM(E4:F$4)");
        assert_eq!(shifted("=\"A1\"&'Tháng 1'!A1&LOG10(B2)", 1, 0), "=\"A1\"&'Tháng 1'!A2&LOG10(B3)");
        assert_eq!(shifted("=A1", -1, 0), "=#REF!");
        assert_eq!(shifted("=SUM(A:A,3:3)", 5, 1), "=SUM(B:B,8:8)");
        assert_eq!(shifted("=Bảng1[Cột A1]+TÊN_A1", 1, 1), "=Bảng1[Cột A1]+TÊN_A1");
    }

    #[test]
    fn inserting_and_deleting_rows_follow_excel() {
        let insert = Structure { sheet: "Chi tiết", axis: Axis::Rows, at: 2, count: 2, insert: true };
        assert_eq!(insert.rewrite("=SUM(A1:A5)+A3+A2", "Chi tiết"), "=SUM(A1:A7)+A5+A2");
        assert_eq!(insert.rewrite("=A5+'chi tiết'!A5", "Khác"), "=A5+'chi tiết'!A7");
        let delete = Structure { insert: false, ..insert };
        assert_eq!(delete.rewrite("=SUM(A1:A5)+A3+A6", "Chi tiết"), "=SUM(A1:A3)+#REF!+A4");
        assert_eq!(delete.rewrite("=SUM(A3:A4)+SUM(A4:A8)+SUM(A1:A3)", "Chi tiết"), "=SUM(#REF!)+SUM(A3:A6)+SUM(A1:A2)");
    }

    #[test]
    fn moved_cells_take_their_references_with_them() {
        let within = Relocation { from: "Lương", area: Area::new(0, 0, 1, 0), to: "Lương", rows: 4, columns: 1 };
        assert_eq!(within.rewrite("=A1+$A$2+A3+SUM(A1:A2)+SUM(A1:A3)", "Lương", "Lương"), "=B5+$B$6+A3+SUM(B5:B6)+SUM(A1:A3)");
        assert_eq!(within.rewrite("=A1+'lương'!A1&\"A1\"", "Khác", "Khác"), "=A1+'Lương'!B5&\"A1\"");
        let across = Relocation { to: "Tháng 1", rows: 0, columns: 0, ..within };
        assert_eq!(across.rewrite("=A1+C1", "Lương", "Lương"), "='Tháng 1'!A1+C1");
        assert_eq!(across.rewrite("=A1+C1+'Tháng 1'!D1", "Lương", "Tháng 1"), "=A1+'Lương'!C1+'Tháng 1'!D1");
    }

    #[test]
    fn renaming_quotes_names_that_need_it() {
        assert_eq!(renamed("=Sheet1!A1&\"Sheet1!A1\"", "sheet1", "Tháng 12"), "='Tháng 12'!A1&\"Sheet1!A1\"");
        assert_eq!(renamed("='Trang tính 1'!A1", "Trang tính 1", "Luong"), "=Luong!A1");
        assert_eq!(renamed("='Lương đ", "Lương", "Luong"), "='Lương đ");
        assert_eq!(quoted_sheet("A1"), "'A1'");
        assert_eq!(quoted_sheet("RC"), "'RC'");
        assert_eq!(quoted_sheet("Report"), "Report");
    }
}
