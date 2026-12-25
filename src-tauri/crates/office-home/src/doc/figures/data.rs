const MOST_ROWS: usize = 400;
const MOST_SERIES: usize = 24;
const LARGEST: f64 = 1e15;
const YEARS: std::ops::RangeInclusive<u32> = 1900..=2099;

#[derive(Clone, Default)]
pub(in crate::doc) struct Series {
    pub name: String,
    pub values: Vec<f64>,
    pub missing: Vec<usize>,
}

#[derive(Clone, Default)]
pub(in crate::doc) struct Data {
    pub categories: Vec<String>,
    pub series: Vec<Series>,
}

fn is_grouped(text: &str, mark: char) -> bool {
    let mut parts = text.trim_start_matches(['+', '-']).split(mark);
    let is_digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    let first = parts.next().unwrap_or_default();
    let rest: Vec<&str> = parts.collect();
    (1..=3).contains(&first.len()) && is_digits(first) && rest.len() > 1 && rest.iter().all(|part| part.len() == 3 && is_digits(part))
}

pub(super) fn number(cell: &str) -> Option<f64> {
    let text: String = cell.chars().filter(|letter| !letter.is_whitespace() && *letter != '%').collect();
    let plain = match (text.rfind(','), text.rfind('.')) {
        _ if is_grouped(&text, '.') => text.replace('.', ""),
        _ if is_grouped(&text, ',') => text.replace(',', ""),
        (Some(comma), Some(dot)) if comma > dot => text.replace('.', "").replacen(',', ".", 1),
        (Some(_), Some(_)) => text.replace(',', ""),
        (Some(_), None) => text.replacen(',', ".", 1),
        _ => text,
    };
    plain.parse::<f64>().ok().filter(|value| value.abs() <= LARGEST)
}

fn is_heading(row: &[String]) -> bool {
    let rest = row.get(1..).unwrap_or_default();
    let years: Vec<u32> = rest.iter().filter_map(|cell| cell.parse().ok()).filter(|year| YEARS.contains(year)).collect();
    !rest.is_empty() && (rest.iter().all(|cell| number(cell).is_none()) || (years.len() == rest.len() && years.is_sorted_by(|first, next| first < next)))
}

impl Data {
    pub fn read(raw: &str) -> Self {
        let split = |line: &str| {
            let mark = if line.contains('\t') { '\t' } else if line.contains(';') { ';' } else { ',' };
            line.split(mark).take(MOST_SERIES + 1).map(|cell| cell.trim().to_owned()).collect::<Vec<_>>()
        };
        let mut rows: Vec<Vec<String>> = raw.lines().filter(|line| !line.trim().is_empty()).take(MOST_ROWS).map(split).collect();
        let count = rows.iter().map(Vec::len).max().unwrap_or_default().saturating_sub(1).max(1);
        let heading = if rows.first().is_some_and(|row| is_heading(row)) { rows.remove(0) } else { Vec::new() };
        let name = |index: usize| match heading.get(index + 1).filter(|name| !name.is_empty()) {
            Some(name) => name.clone(),
            None if count > 1 => format!("Chuỗi {}", index + 1),
            None => heading.first().cloned().unwrap_or_else(|| "Giá trị".to_owned()),
        };
        let mut data = Self { categories: Vec::new(), series: (0..count).map(|index| Series { name: name(index), ..Series::default() }).collect() };
        rows.into_iter().for_each(|row| data.add(row));
        data
    }

    fn add(&mut self, row: Vec<String>) {
        let values: Vec<Option<f64>> = (0..self.series.len()).map(|index| number(row.get(index + 1)?)).collect();
        let Some(name) = row.into_iter().next().filter(|name| !name.is_empty() && values.iter().any(Option::is_some)) else { return };
        for (series, value) in self.series.iter_mut().zip(values) {
            if value.is_none() {
                series.missing.push(series.values.len());
            }
            series.values.push(value.unwrap_or_default());
        }
        self.categories.push(name);
    }

    pub fn is_empty(&self) -> bool {
        self.categories.is_empty()
    }

    pub fn first(&self, index: usize) -> &[f64] {
        self.series.get(index).map_or(&[], |series| &series.values)
    }

    pub fn all(&self) -> impl Iterator<Item = f64> + '_ {
        self.series.iter().flat_map(|series| series.values.iter().copied())
    }

    pub fn total(&self, row: usize) -> f64 {
        self.series.iter().map(|series| series.values[row].max(0.0)).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_tables_are_read_like_the_web_editor() {
        let data = Data::read("Tháng, 2025, 2026\nT1, 80, 95\nT2, , 1.5\n, 4\nT3, x, y");
        assert_eq!(data.categories, ["T1", "T2"]);
        assert_eq!((data.series[1].name.as_str(), data.first(1), &data.series[0].missing[..]), ("2026", &[95.0, 1.5][..], &[1][..]));
        assert_eq!(["1.234.567", "1,5", "1.234,5", "1,234.5", "40%"].map(|text| number(text).unwrap()), [1_234_567.0, 1.5, 1234.5, 1234.5, 40.0]);
        assert_eq!(["", "x", "inf", "1e300"].map(number), [None; 4]);
        assert!(Data::read("").is_empty());
        assert_eq!(Data::read("a;1\nb;2").series[0].name, "Giá trị");
    }
}
