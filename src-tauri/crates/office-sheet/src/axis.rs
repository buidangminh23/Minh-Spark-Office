use crate::book::{Line, Sheet};
use crate::formula::Axis;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default)]
pub struct Offsets {
    default: f64,
    count: u32,
    custom: Vec<(u32, f64, f64)>,
}

impl Offsets {
    pub fn of(sheet: &Sheet, axis: Axis) -> Self {
        match axis {
            Axis::Rows => Self::new(sheet.default_height, sheet.row_count, &sheet.rows, |line| line.row_height(sheet.default_height)),
            Axis::Columns => Self::new(sheet.default_width, sheet.column_count, &sheet.columns, |line| line.w.unwrap_or(sheet.default_width)),
        }
    }

    fn new(default: f64, count: u32, lines: &BTreeMap<u32, Line>, size: impl Fn(&Line) -> f64) -> Self {
        let mut extra = 0.0;
        let mut custom = Vec::new();
        for (&index, line) in lines.range(..count) {
            let size = if line.hidden() { 0.0 } else { size(line).max(0.0) };
            if size != default {
                extra += size - default;
                custom.push((index, size, extra));
            }
        }
        Self { default, count, custom }
    }

    pub fn count(&self) -> u32 {
        self.count
    }

    pub fn size(&self, index: u32) -> f64 {
        self.custom.binary_search_by_key(&index, |line| line.0).map_or(self.default, |found| self.custom[found].1)
    }

    pub fn start(&self, index: u32) -> f64 {
        let before = self.custom.partition_point(|line| line.0 < index);
        f64::from(index) * self.default + if before == 0 { 0.0 } else { self.custom[before - 1].2 }
    }

    pub fn end(&self, index: u32) -> f64 {
        self.start(index) + self.size(index)
    }

    pub fn total(&self) -> f64 {
        self.start(self.count)
    }

    pub fn at(&self, position: f64) -> u32 {
        let (mut low, mut high) = (0, self.count.saturating_sub(1));
        while low < high {
            let middle = low + (high - low) / 2;
            if self.end(middle) > position { high = middle } else { low = middle + 1 }
        }
        low
    }

    pub fn next_shown(&self, index: u32, forward: bool) -> Option<u32> {
        let mut index = index;
        loop {
            index = if forward { index.checked_add(1).filter(|&next| next < self.count)? } else { index.checked_sub(1)? };
            if self.size(index) > 0.0 {
                return Some(index);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_count_custom_and_hidden_lines() {
        let mut sheet = Sheet::new("a");
        sheet.rows.insert(1, Line { h: Some(50.0), ..Line::default() });
        sheet.rows.insert(3, Line { hd: Some(serde_json::json!(1)), ..Line::default() });
        let rows = Offsets::of(&sheet, Axis::Rows);
        assert_eq!((rows.start(2), rows.start(4), rows.size(3)), (74.0, 98.0, 0.0));
        assert_eq!((rows.at(0.0), rows.at(24.0), rows.at(73.9), rows.at(98.0)), (0, 1, 1, 4));
        assert_eq!(rows.at(1e9), 999);
        assert_eq!(rows.next_shown(2, true), Some(4));
        assert_eq!(rows.next_shown(0, false), None);
    }
}
