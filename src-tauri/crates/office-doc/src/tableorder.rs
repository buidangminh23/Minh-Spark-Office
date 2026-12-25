use std::cmp::Ordering;

const LETTERS: [&str; 33] = [
    "aàáảãạ", "ăằắẳẵặ", "âầấẩẫậ", "b", "c", "d", "đ", "eèéẻẽẹ", "êềếểễệ", "f", "g", "h", "iìíỉĩị", "j", "k", "l", "m", "n", "oòóỏõọ", "ôồốổỗộ", "ơờớởỡợ", "p", "q", "r", "s", "t", "uùúủũụ", "ưừứửữự", "v", "w", "x",
    "yỳýỷỹỵ", "z",
];
const MONEY_SIGNS: [char; 3] = ['$', '€', '₫'];
const UNITS: [&str; 7] = ["₫", "vnđ", "vnd", "đồng", "đ", "$", "€"];
const GROUP: usize = 3;

#[derive(Clone, Debug, PartialEq, PartialOrd)]
enum Part {
    Sign(char),
    Number(f64),
    Letter(usize),
    Other(char),
}

fn part(letter: char) -> Option<Part> {
    if ('\u{300}'..='\u{36f}').contains(&letter) || letter.is_whitespace() && letter != ' ' {
        return None;
    }
    let place = LETTERS.iter().position(|group| group.contains(letter));
    Some(place.map_or(if letter.is_alphanumeric() { Part::Other(letter) } else { Part::Sign(letter) }, Part::Letter))
}

fn parts(text: &str) -> Vec<Part> {
    let mut parts = Vec::new();
    for letter in text.trim().chars().flat_map(char::to_lowercase) {
        match (letter.to_digit(10), parts.last_mut()) {
            (Some(digit), Some(Part::Number(number))) => *number = *number * 10.0 + f64::from(digit),
            (Some(digit), _) => parts.push(Part::Number(f64::from(digit))),
            (None, _) => parts.extend(part(letter)),
        }
    }
    parts
}

fn is_grouped(text: &str, separator: char) -> bool {
    let mut groups = text.trim_start_matches('-').split(separator);
    let first = groups.next().unwrap_or_default();
    let rest: Vec<&str> = groups.collect();
    let digits = |group: &str| !group.is_empty() && group.bytes().all(|byte| byte.is_ascii_digit());
    !rest.is_empty() && first.len() <= GROUP && digits(first) && rest.iter().all(|group| group.len() == GROUP && digits(group))
}

fn plain(text: &str) -> String {
    let (whole, share) = text.split_once('.').unwrap_or((text, ""));
    let by_comma = is_grouped(whole, ',') && (whole.matches(',').count() > 1 || !share.is_empty()) && !share.contains([',', '.']);
    match () {
        () if by_comma => text.replace(',', ""),
        () if text.contains(',') => text.replace('.', "").replacen(',', ".", 1),
        () if is_grouped(text, '.') => text.replace('.', ""),
        () => text.to_owned(),
    }
}

pub fn number_of(text: &str) -> Option<f64> {
    let tight: String = text.chars().filter(|letter| !letter.is_whitespace()).flat_map(char::to_lowercase).collect();
    let tight = tight.strip_prefix(MONEY_SIGNS).unwrap_or(&tight);
    let bare = UNITS.iter().chain(&["%"]).find_map(|unit| tight.strip_suffix(unit)).unwrap_or(tight);
    let value = bare.strip_prefix('(').and_then(|inner| inner.strip_suffix(')')).map_or_else(|| bare.to_owned(), |inner| format!("-{inner}"));
    let digits = value.strip_prefix('-').unwrap_or(&value);
    if !digits.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b',')) || !digits.bytes().any(|byte| byte.is_ascii_digit()) {
        return None;
    }
    plain(&value).parse::<f64>().ok().filter(|number| number.is_finite())
}

fn date_of(text: &str) -> Option<f64> {
    let fields: Vec<&str> = text.trim().split(['/', '.', '-']).collect();
    let [day, month, year] = fields[..] else { return None };
    let number = |field: &str, most: usize| field.parse::<u32>().ok().filter(|_| field.len() <= most);
    let (day, month) = (number(day, 2).filter(|day| *day <= 31)?, number(month, 2).filter(|month| *month <= 12)?);
    Some(f64::from(number(year, 4).filter(|_| year.len() == 4)? * 10_000 + month * 100 + day))
}

pub fn compare_words(left: &str, right: &str) -> Ordering {
    parts(left).partial_cmp(&parts(right)).unwrap_or(Ordering::Equal)
}

pub fn compare(left: &str, right: &str) -> Ordering {
    let rank = |text: &str| match number_of(text).or_else(|| date_of(text)) {
        _ if text.trim().is_empty() => (0, 0.0),
        Some(value) => (1, value),
        None => (2, 0.0),
    };
    let (first, second) = (rank(left), rank(right));
    first.0.cmp(&second.0).then_with(|| first.1.total_cmp(&second.1)).then_with(|| if first.0 == 2 { compare_words(left, right) } else { Ordering::Equal })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_read_the_vietnamese_way() {
        for (text, wanted) in [("1.234", Some(1234.0)), ("1.234,5", Some(1234.5)), ("1,234.5", Some(1234.5)), ("1,5", Some(1.5)), ("1,234,567", Some(1_234_567.0)), ("(12)", Some(-12.0)), ("12 000 đ", Some(12000.0)), ("45%", Some(45.0)), ("$3.5", Some(3.5)), ("-7", Some(-7.0)), ("a1", None), ("", None), (".", None), ("1.2.3", None)] {
            assert_eq!(number_of(text), wanted, "{text}");
        }
    }

    #[test]
    fn cells_are_ordered_by_blank_number_date_and_word() {
        let mut cells = vec!["đá", "dưa", "Ăn", "an", "mục 10", "mục 2", "3", "", "12", "ân", "02/01/2026", "01/02/2025"];
        cells.sort_by(|left, right| compare(left, right));
        assert_eq!(cells, ["", "3", "12", "01/02/2025", "02/01/2026", "an", "Ăn", "ân", "dưa", "đá", "mục 2", "mục 10"]);
    }
}
