use super::condition::{collated, Condition};
use super::names::{fold, guess, header_words, FieldMap, StdField};
use std::collections::{BTreeSet, HashSet};

const GENDERS: [(&str, &str); 2] = [("nam", "Ông"), ("nữ", "Bà")];
const SEPARATOR: &str = "|";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Recipients {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub excluded: BTreeSet<usize>,
    pub map: FieldMap,
}

fn unique(name: String, known: &[String]) -> String {
    let mut own = name.clone();
    let mut copy = 2;
    while known.contains(&own) {
        own = format!("{name} ({copy})");
        copy += 1;
    }
    own
}

impl Recipients {
    pub fn new(table: Vec<Vec<String>>) -> Self {
        let trimmed = table.into_iter().map(|row| row.iter().map(|cell| cell.replace("\r\n", "\n").replace('\r', "\n").trim().to_owned()).collect::<Vec<String>>());
        let mut table = trimmed.filter(|row| row.iter().any(|cell| !cell.is_empty()));
        let head = table.next().unwrap_or_default();
        let body: Vec<Vec<String>> = table.collect();
        let width = body.iter().map(Vec::len).max().unwrap_or_default().max(head.len());
        let is_filled = |row: &[String], at: usize| row.get(at).is_some_and(|cell| !cell.is_empty());
        let columns: Vec<usize> = (0..width).filter(|at| is_filled(&head, *at) || body.iter().any(|row| is_filled(row, *at))).collect();
        let mut headers: Vec<String> = Vec::with_capacity(columns.len());
        for at in &columns {
            let name = head.get(*at).filter(|name| !name.is_empty()).cloned().unwrap_or_else(|| format!("Cột {}", at + 1));
            headers.push(unique(name, &headers));
        }
        let rows = body.into_iter().map(|mut row| columns.iter().map(|at| row.get_mut(*at).map(std::mem::take).unwrap_or_default()).collect()).collect();
        let map = guess(&headers);
        Self { headers, rows, excluded: BTreeSet::new(), map }
    }

    pub fn column(&self, name: &str) -> Option<usize> {
        self.headers.iter().position(|header| header == name)
    }

    pub fn value(&self, row: Option<usize>, name: &str) -> &str {
        row.and_then(|row| self.rows.get(row)?.get(self.column(name)?)).map_or("", String::as_str)
    }

    pub fn active(&self) -> Vec<usize> {
        (0..self.rows.len()).filter(|row| !self.excluded.contains(row)).collect()
    }

    pub fn guess_map(&mut self) {
        self.map = guess(&self.headers);
    }

    pub fn is_mapped(&self) -> bool {
        self.map.iter().any(Option::is_some)
    }

    fn read(&self, row: usize, field: StdField) -> &str {
        self.map[field as usize].and_then(|column| self.rows.get(row)?.get(column)).map_or("", |value| value.trim())
    }

    pub fn std_value(&self, row: usize, field: StdField) -> String {
        let own = self.read(row, field);
        let full = || self.read(row, StdField::FullName);
        match field {
            StdField::Title => GENDERS.iter().find(|entry| entry.0 == header_words(own)).map_or(own, |entry| entry.1).to_owned(),
            StdField::FullName if own.is_empty() => {
                let parts = [self.read(row, StdField::LastName), self.read(row, StdField::FirstName)];
                parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
            }
            StdField::FirstName if own.is_empty() => full().split_whitespace().next_back().unwrap_or_default().to_owned(),
            StdField::LastName if own.is_empty() => full().split_whitespace().next().unwrap_or_default().to_owned(),
            _ => own.to_owned(),
        }
    }

    pub fn find(&self, query: &str, column: Option<usize>) -> Vec<usize> {
        let wanted = fold(query);
        let holds = |value: &String| fold(value).contains(&wanted);
        let fits = |row: &Vec<String>| match column {
            Some(column) => row.get(column).is_some_and(holds),
            None => row.iter().any(holds),
        };
        if wanted.is_empty() { Vec::new() } else { (0..self.rows.len()).filter(|row| fits(&self.rows[*row])).collect() }
    }

    pub fn toggle(&mut self, row: usize) {
        if !self.excluded.remove(&row) && row < self.rows.len() {
            self.excluded.insert(row);
        }
    }

    pub fn include_all(&mut self, on: bool) {
        self.excluded = if on { BTreeSet::new() } else { (0..self.rows.len()).collect() };
    }

    pub fn keep_only(&mut self, condition: &Condition) {
        self.excluded = (0..self.rows.len()).filter(|row| !condition.holds(self, Some(*row))).collect();
    }

    pub fn exclude_repeated(&mut self) {
        let mut seen = HashSet::new();
        let repeated = self.rows.iter().enumerate().filter(|(_, row)| !seen.insert(fold(&row.join(SEPARATOR)))).map(|entry| entry.0);
        self.excluded.extend(repeated);
    }

    pub fn sort_by(&mut self, column: usize) {
        let mut order: Vec<(Vec<(u8, f64)>, usize)> = self.rows.iter().enumerate().map(|(at, row)| (collated(row.get(column).map_or("", String::as_str), true), at)).collect();
        order.sort_by(|left, right| left.0.partial_cmp(&right.0).unwrap_or(std::cmp::Ordering::Equal));
        self.excluded = order.iter().enumerate().filter(|(_, entry)| self.excluded.contains(&entry.1)).map(|entry| entry.0).collect();
        self.rows = order.into_iter().map(|entry| std::mem::take(&mut self.rows[entry.1])).collect();
    }

    pub fn put(&mut self, (row, column): (usize, usize), value: &str) {
        if let Some(cell) = self.rows.get_mut(row).and_then(|row| row.get_mut(column)) {
            value.trim().clone_into(cell);
        }
    }

    pub fn add_row(&mut self) -> usize {
        self.rows.push(vec![String::new(); self.headers.len()]);
        self.rows.len() - 1
    }
}
