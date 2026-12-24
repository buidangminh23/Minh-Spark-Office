use crate::cell::Value;
use chrono::{Datelike, Local, NaiveDate};

const LARGEST_PRECISE_DIGITS: usize = 15;
const SECONDS_PER_DAY: f64 = 86_400.0;
const FIRST_RELIABLE_SERIAL: i64 = 61;

#[derive(Clone, Debug, PartialEq)]
pub struct Typed {
    pub value: Value,
    pub formula: Option<String>,
    pub pattern: Option<String>,
    pub forced_text: bool,
}

impl Typed {
    fn value(value: Value) -> Self {
        Self { value, formula: None, pattern: None, forced_text: false }
    }

    fn number(number: f64, pattern: Option<&str>) -> Self {
        Self { pattern: pattern.map(str::to_owned), ..Self::value(Value::Number(number)) }
    }
}

struct Number {
    value: f64,
    grouped: bool,
    decimals: usize,
}

pub fn parse(text: &str, vietnamese: bool, text_format: bool) -> Typed {
    if text.is_empty() {
        return Typed::value(Value::Empty);
    }
    if let Some(literal) = text.strip_prefix('\'') {
        return Typed { forced_text: true, ..Typed::value(Value::text(literal)) };
    }
    if text_format {
        return Typed::value(Value::text(text));
    }
    if text.starts_with('=') && text.len() > 1 {
        return Typed { formula: Some(text.to_owned()), ..Typed::value(Value::Empty) };
    }
    let trimmed = text.trim();
    parse_boolean(trimmed)
        .or_else(|| parse_amount(trimmed, vietnamese))
        .or_else(|| parse_moment(trimmed, vietnamese))
        .unwrap_or_else(|| Typed::value(Value::text(text)))
}

fn parse_boolean(text: &str) -> Option<Typed> {
    let flag = if text.eq_ignore_ascii_case("true") { true } else if text.eq_ignore_ascii_case("false") { false } else { return None };
    Some(Typed::value(Value::Boolean(flag)))
}

fn parse_amount(text: &str, vietnamese: bool) -> Option<Typed> {
    if let Some(percent) = text.strip_suffix('%') {
        let number = parse_number(percent.trim_end(), vietnamese)?;
        let pattern = decimals("0", number.decimals) + "%";
        let value: f64 = format!("{:.14e}", number.value / 100.0).parse().ok()?;
        return Some(Typed::number(value, Some(&pattern)));
    }
    if let Some(dong) = ["₫", "đ", "Đ", "VND", "VNĐ", "vnd", "vnđ"].iter().find_map(|unit| text.strip_suffix(unit)) {
        let number = parse_number(dong.trim_end(), vietnamese)?;
        return Some(Typed::number(number.value, Some("#,##0 \"₫\"")));
    }
    if let Some(dollars) = text.strip_prefix('$') {
        let number = parse_number(dollars.trim_start(), vietnamese)?;
        return Some(Typed::number(number.value, Some("$#,##0.00")));
    }
    let number = parse_number(text, vietnamese)?;
    let pattern = number.grouped.then(|| decimals("#,##0", number.decimals));
    Some(Typed::number(number.value, pattern.as_deref()))
}

fn decimals(whole: &str, count: usize) -> String {
    if count == 0 { whole.to_owned() } else { format!("{whole}.{}", "0".repeat(count)) }
}

fn is_grouped(whole: &str, separator: char) -> bool {
    let mut groups = whole.split(separator);
    let first = groups.next().unwrap_or_default();
    (1..=3).contains(&first.len()) && !first.starts_with('0') && whole.contains(separator) && groups.all(|group| group.len() == 3)
}

fn parse_number(text: &str, vietnamese: bool) -> Option<Number> {
    let (sign, body) = match text.as_bytes().first()? {
        b'-' => (-1.0, &text[1..]),
        b'+' => (1.0, &text[1..]),
        _ => (1.0, text),
    };
    let digits = body.bytes().filter(u8::is_ascii_digit).count();
    if digits == 0 || digits > LARGEST_PRECISE_DIGITS || !body.starts_with(|first: char| first.is_ascii_digit() || matches!(first, '.' | ',')) {
        return None;
    }
    if let Some(number) = parse_scientific(body, sign) {
        return Some(number);
    }
    if !body.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b',')) {
        return None;
    }
    let (whole, fraction, grouped) = split_number(body, vietnamese)?;
    let value: f64 = format!("{whole}.{fraction}0").parse().ok()?;
    Some(Number { value: sign * value, grouped, decimals: fraction.len() })
}

fn parse_scientific(body: &str, sign: f64) -> Option<Number> {
    let (mantissa, exponent) = body.split_once(['e', 'E'])?;
    exponent.parse::<i32>().ok()?;
    let value: f64 = format!("{}e{exponent}", mantissa.replace(',', ".")).parse().ok()?;
    value.is_finite().then_some(Number { value: sign * value, grouped: false, decimals: 0 })
}

fn split_number(body: &str, vietnamese: bool) -> Option<(String, String, bool)> {
    let (group, point) = if vietnamese { ('.', ',') } else { (',', '.') };
    let read = |group: char, point: char| {
        let (whole, fraction) = body.split_once(point).unwrap_or((body, ""));
        let grouped = is_grouped(whole, group);
        let clean = grouped || !whole.contains(group);
        (clean && !fraction.contains([group, point])).then(|| (whole.replace(group, ""), fraction.to_owned(), grouped))
    };
    let (whole, fraction, grouped) = read(group, point).or_else(|| read(point, group))?;
    Some((if whole.is_empty() { "0".to_owned() } else { whole }, fraction, grouped))
}

pub fn serial_of(date: NaiveDate) -> Option<i64> {
    let epoch = NaiveDate::from_ymd_opt(1899, 12, 30)?;
    Some((date - epoch).num_days()).filter(|&serial| serial >= FIRST_RELIABLE_SERIAL)
}

fn parse_date(text: &str, vietnamese: bool) -> Option<(i64, String)> {
    let separator = text.chars().find(|letter| matches!(letter, '/' | '-'))?;
    let parts: Vec<&str> = text.split(separator).collect();
    if parts.iter().any(|part| part.is_empty() || part.len() > 4 || !part.bytes().all(|digit| digit.is_ascii_digit())) {
        return None;
    }
    let number = |index: usize| parts.get(index).and_then(|part| part.parse::<u32>().ok());
    let (first, second) = (number(0)?, number(1)?);
    if parts.len() == 3 && parts[0].len() == 4 {
        let date = NaiveDate::from_ymd_opt(first as i32, second, number(2)?)?;
        return Some((serial_of(date)?, "yyyy-mm-dd".to_owned()));
    }
    let (day, month) = if vietnamese { (first, second) } else { (second, first) };
    let year = match parts.len() {
        2 => Local::now().year(),
        3 if parts[2].len() == 4 => number(2)? as i32,
        3 if parts[2].len() == 2 => number(2)? as i32 + if number(2)? < 30 { 2000 } else { 1900 },
        _ => return None,
    };
    let pattern = if vietnamese { ["dd", "mm", "yyyy"] } else { ["mm", "dd", "yyyy"] }.join(&separator.to_string());
    Some((serial_of(NaiveDate::from_ymd_opt(year, month, day)?)?, pattern))
}

fn parse_clock(text: &str) -> Option<(f64, &'static str)> {
    let parts: Vec<&str> = text.split(':').collect();
    if !(2..=3).contains(&parts.len()) || parts.iter().any(|part| part.is_empty() || part.len() > 2) {
        return None;
    }
    let numbers: Vec<u32> = parts.iter().map(|part| part.parse().ok()).collect::<Option<_>>()?;
    let seconds = numbers.get(2).copied().unwrap_or(0);
    if numbers[0] > 23 || numbers[1] > 59 || seconds > 59 {
        return None;
    }
    let total = numbers[0] * 3600 + numbers[1] * 60 + seconds;
    Some((f64::from(total) / SECONDS_PER_DAY, if numbers.len() == 3 { "hh:mm:ss" } else { "hh:mm" }))
}

fn parse_moment(text: &str, vietnamese: bool) -> Option<Typed> {
    if let Some((fraction, pattern)) = parse_clock(text) {
        return Some(Typed::number(fraction, Some(pattern)));
    }
    let (day, clock) = text.split_once([' ', 'T']).map_or((text, None), |(day, clock)| (day, Some(clock.trim())));
    let (serial, mut pattern) = parse_date(day, vietnamese)?;
    let mut value = serial as f64;
    if let Some(clock) = clock {
        let (fraction, clock_pattern) = parse_clock(clock)?;
        value += fraction;
        pattern = format!("{pattern} {clock_pattern}");
    }
    Some(Typed::number(value, Some(&pattern)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn number(text: &str, vietnamese: bool) -> Option<(f64, Option<String>)> {
        let typed = parse(text, vietnamese, false);
        Some((typed.value.as_number()?, typed.pattern))
    }

    fn with(pattern: &str) -> Option<String> {
        Some(pattern.to_owned())
    }

    #[test]
    fn vietnamese_numbers_use_a_decimal_comma() {
        assert_eq!(number("1.234.567", true), Some((1_234_567.0, with("#,##0"))));
        assert_eq!(number("1.234,5", true), Some((1234.5, with("#,##0.0"))));
        assert_eq!(number("3,25", true), Some((3.25, None)));
        assert_eq!(number("1.5", true), Some((1.5, None)));
        assert_eq!(number("1,234,567.25", true), Some((1_234_567.25, with("#,##0.00"))));
        assert_eq!(number("-12", true), Some((-12.0, None)));
        assert_eq!(number("1.23.4", true), None);
        assert_eq!(number("1234567890123456", true), None);
    }

    #[test]
    fn english_numbers_use_a_decimal_point() {
        assert_eq!(number("1,500", false), Some((1500.0, with("#,##0"))));
        assert_eq!(number("1.500", false), Some((1.5, None)));
    }

    #[test]
    fn money_percent_and_exponent() {
        assert_eq!(number("250.000 đ", true), Some((250_000.0, with("#,##0 \"₫\""))));
        assert_eq!(number("8,5%", true), Some((0.085, with("0.0%"))));
        assert_eq!(number("2e3", true), Some((2000.0, None)));
        assert_eq!(number("e3", true), None);
        assert_eq!(number("5a", true), None);
    }

    #[test]
    fn dates_and_times_become_serials() {
        assert_eq!(number("24/12/2026", true), Some((46_380.0, with("dd/mm/yyyy"))));
        assert_eq!(number("2026-12-24 06:00", true), Some((46_380.25, with("yyyy-mm-dd hh:mm"))));
        assert_eq!(number("12:00", true), Some((0.5, with("hh:mm"))));
        assert_eq!(number("31/2/2026", true), None);
        assert_eq!(number("25:00", true), None);
    }

    #[test]
    fn text_formulas_and_booleans() {
        assert_eq!(parse("'0123", true, false), Typed { forced_text: true, ..Typed::value(Value::text("0123")) });
        assert_eq!(parse("12", true, true).value, Value::text("12"));
        assert_eq!(parse("=A1+1", true, false).formula.as_deref(), Some("=A1+1"));
        assert_eq!(parse("=", true, false).value, Value::text("="));
        assert_eq!(parse("true", true, false).value, Value::Boolean(true));
        assert_eq!(parse(" Nguyễn Văn A", true, false).value, Value::text(" Nguyễn Văn A"));
    }
}
