use crate::cell::Value;
use ironcalc_base::formatter::format::format_number;
use ironcalc_base::locale::{get_locale, Locale};

const VIETNAMESE_LIKE_LOCALE: &str = "de";
const ENGLISH_LOCALE: &str = "en";
const SHOWN_DIGITS: usize = 11;
const EDITED_DIGITS: usize = 15;
const LARGEST_PLAIN: f64 = 1e15;
const SMALLEST_PLAIN: f64 = 1e-9;
pub const TEXT_PATTERN: &str = "@";
pub const GENERAL_PATTERN: &str = "General";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tint {
    Red,
    Green,
    Blue,
    Yellow,
    Magenta,
    Cyan,
    White,
    Black,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shown {
    pub text: String,
    pub tint: Option<Tint>,
}

fn locale(vietnamese: bool) -> Option<&'static Locale> {
    get_locale(if vietnamese { VIETNAMESE_LIKE_LOCALE } else { ENGLISH_LOCALE }).ok()
}

pub fn is_general(pattern: Option<&str>) -> bool {
    pattern.is_none_or(|pattern| pattern.is_empty() || pattern.eq_ignore_ascii_case(GENERAL_PATTERN))
}

pub fn show(value: &Value, pattern: Option<&str>, vietnamese: bool) -> Shown {
    let text = match value {
        Value::Empty => String::new(),
        Value::Text(text) => text.to_string(),
        Value::Boolean(flag) => if *flag { "TRUE" } else { "FALSE" }.to_owned(),
        Value::Number(number) if is_general(pattern) || pattern == Some(TEXT_PATTERN) => plain(*number, SHOWN_DIGITS, vietnamese),
        Value::Number(number) => return formatted(*number, pattern.unwrap_or_default(), vietnamese),
    };
    Shown { text, tint: None }
}

fn formatted(number: f64, pattern: &str, vietnamese: bool) -> Shown {
    let (pattern, tint) = split_tint(pattern, number);
    let pattern = if vietnamese { with_vietnamese_names(&pattern, number) } else { pattern };
    let shown = locale(vietnamese).map(|locale| format_number(number, &pattern, locale));
    match shown {
        Some(shown) if shown.error.is_none() => Shown { text: shown.text, tint },
        _ => Shown { text: plain(number, SHOWN_DIGITS, vietnamese), tint },
    }
}

fn with_vietnamese_names(pattern: &str, number: f64) -> String {
    const DAYS: [&str; 7] = ["Thứ Bảy", "Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu"];
    const SHORT_DAYS: [&str; 7] = ["T7", "CN", "T2", "T3", "T4", "T5", "T6"];
    let masked = mask_quoted(pattern).to_ascii_lowercase();
    if !masked.contains("mmm") && !masked.contains("ddd") {
        return pattern.to_owned();
    }
    let day = (number.max(0.0) as u64 % 7) as usize;
    let mut output = String::with_capacity(pattern.len() + 16);
    let mut index = 0;
    while let Some(letter) = pattern[index..].chars().next() {
        let run = masked[index..].chars().take_while(|&next| next == masked[index..].chars().next().unwrap_or_default()).count();
        match (letter.to_ascii_lowercase(), run) {
            ('m', 4) => output.push_str("\"tháng \"m"),
            ('m', 3 | 5..) => output.push_str("\"thg \"m"),
            ('d', 4..) => output.push_str(&format!("\"{}\"", DAYS[day])),
            ('d', 3) => output.push_str(&format!("\"{}\"", SHORT_DAYS[day])),
            _ => {
                output.push(letter);
                index += letter.len_utf8();
                continue;
            }
        }
        index += run;
    }
    output
}

fn split_tint(pattern: &str, number: f64) -> (String, Option<Tint>) {
    if !pattern.contains('[') {
        return (pattern.to_owned(), None);
    }
    let sections: Vec<&str> = pattern.split(';').collect();
    let used = match sections.len() {
        1 => 0,
        2 => usize::from(number < 0.0),
        _ if number < 0.0 => 1,
        _ if number == 0.0 => 2,
        _ => 0,
    };
    let mut tint = None;
    let kept: Vec<String> = sections
        .iter()
        .enumerate()
        .map(|(index, section)| {
            let Some((color, rest)) = leading_tint(section) else { return (*section).to_owned() };
            if index == used {
                tint = Some(color);
            }
            rest.to_owned()
        })
        .collect();
    (kept.join(";"), tint)
}

fn leading_tint(section: &str) -> Option<(Tint, &str)> {
    let (name, rest) = section.trim_start().strip_prefix('[')?.split_once(']')?;
    let tint = match name.to_ascii_lowercase().as_str() {
        "red" => Tint::Red,
        "green" => Tint::Green,
        "blue" => Tint::Blue,
        "yellow" => Tint::Yellow,
        "magenta" => Tint::Magenta,
        "cyan" => Tint::Cyan,
        "white" => Tint::White,
        "black" => Tint::Black,
        _ => return None,
    };
    Some((tint, rest))
}

pub fn plain(number: f64, digits: usize, vietnamese: bool) -> String {
    let size = number.abs();
    let text = if size != 0.0 && !(SMALLEST_PLAIN..LARGEST_PLAIN).contains(&size) {
        scientific(number, digits.min(6))
    } else if number.fract() == 0.0 {
        format!("{}", number as i64)
    } else {
        let whole = if size < 1.0 { 0 } else { size.log10().floor() as usize + 1 };
        let fixed = format!("{number:.*}", digits.saturating_sub(whole).max(1));
        let trimmed = fixed.trim_end_matches('0').trim_end_matches('.');
        if trimmed == "-0" { "0".to_owned() } else { trimmed.to_owned() }
    };
    if vietnamese { text.replace('.', ",") } else { text }
}

fn scientific(number: f64, digits: usize) -> String {
    let text = format!("{number:.*e}", digits.saturating_sub(1));
    let Some((mantissa, exponent)) = text.split_once('e') else { return text };
    let mantissa = if mantissa.contains('.') { mantissa.trim_end_matches('0').trim_end_matches('.') } else { mantissa };
    let (sign, size) = exponent.strip_prefix('-').map_or(('+', exponent), |size| ('-', size));
    format!("{mantissa}E{sign}{size:0>2}")
}

pub fn is_percent(pattern: &str) -> bool {
    mask_quoted(pattern).contains('%')
}

pub fn is_moment(pattern: &str) -> bool {
    let mut quoted = false;
    let mut bracketed = false;
    pattern.chars().any(|letter| {
        match letter {
            '"' => quoted = !quoted,
            '[' => bracketed = true,
            ']' => bracketed = false,
            _ => {}
        }
        !quoted && !bracketed && matches!(letter.to_ascii_lowercase(), 'y' | 'd' | 'h' | 's' | 'm')
    })
}

pub fn editable(value: &Value, pattern: Option<&str>, vietnamese: bool) -> String {
    match value {
        Value::Number(number) if !is_general(pattern) => {
            let pattern = pattern.unwrap_or_default();
            if is_moment(pattern) {
                return editable_moment(*number, vietnamese);
            }
            if pattern.trim_end().ends_with('%') {
                return format!("{}%", plain(number * 100.0, EDITED_DIGITS, vietnamese));
            }
            plain(*number, EDITED_DIGITS, vietnamese)
        }
        Value::Number(number) => plain(*number, EDITED_DIGITS, vietnamese),
        value => show(value, None, vietnamese).text,
    }
}

fn editable_moment(number: f64, vietnamese: bool) -> String {
    let day = if vietnamese { "dd/mm/yyyy" } else { "mm/dd/yyyy" };
    let pattern = match (number.trunc() != 0.0, number.fract() != 0.0) {
        (true, false) => day.to_owned(),
        (true, true) => format!("{day} hh:mm:ss"),
        (false, _) => "hh:mm:ss".to_owned(),
    };
    formatted(number, &pattern, vietnamese).text
}

pub fn with_decimals(pattern: Option<&str>, delta: i32) -> Option<String> {
    const MOST_DECIMALS: i32 = 6;
    let pattern = pattern.unwrap_or(GENERAL_PATTERN).trim();
    if pattern == TEXT_PATTERN {
        return None;
    }
    if is_general(Some(pattern)) {
        return (delta > 0).then(|| format!("#,##0.{}", "0".repeat(delta.min(MOST_DECIMALS) as usize)));
    }
    let masked = mask_quoted(pattern);
    if let Some(point) = masked.find(".0") {
        let count = masked[point + 1..].bytes().take_while(|&digit| digit == b'0').count();
        let next = (count as i32 + delta).clamp(0, MOST_DECIMALS) as usize;
        let fraction = if next == 0 { String::new() } else { format!(".{}", "0".repeat(next)) };
        return Some(format!("{}{fraction}{}", &pattern[..point], &pattern[point + 1 + count..]));
    }
    let first = masked.split(';').next().unwrap_or_default();
    let last = first.rfind(['0', '#'])?;
    if delta <= 0 {
        return Some(pattern.to_owned());
    }
    Some(format!("{}.{}{}", &pattern[..=last], "0".repeat(delta.min(MOST_DECIMALS) as usize), &pattern[last + 1..]))
}

fn mask_quoted(pattern: &str) -> String {
    let mut quoted = false;
    let mut masked = String::with_capacity(pattern.len());
    for letter in pattern.chars() {
        if letter == '"' {
            quoted = !quoted;
        }
        if quoted { masked.extend(std::iter::repeat_n('_', letter.len_utf8())) } else { masked.push(letter) }
    }
    masked
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(number: f64, pattern: &str, vietnamese: bool) -> String {
        show(&Value::Number(number), Some(pattern), vietnamese).text
    }

    #[test]
    fn numbers_follow_the_workbook_language() {
        assert_eq!(text(1_234_567.5, "#,##0.00", true), "1.234.567,50");
        assert_eq!(text(1_234_567.5, "#,##0.00", false), "1,234,567.50");
        assert_eq!(text(250_000.0, "#,##0 \"₫\"", true), "250.000 ₫");
        assert_eq!(text(0.085, "0.0%", true), "8,5%");
        assert_eq!(text(46_380.0, "dd/mm/yyyy", true), "24/12/2026");
        assert_eq!(text(0.5, "hh:mm", true), "12:00");
    }

    #[test]
    fn general_numbers_stay_short() {
        assert_eq!(plain(0.1 + 0.2, SHOWN_DIGITS, true), "0,3");
        assert_eq!(plain(123_456_789_012.0, SHOWN_DIGITS, true), "123456789012");
        assert_eq!(plain(1e20, SHOWN_DIGITS, false), "1E+20");
        assert_eq!(plain(-0.000_000_000_12, SHOWN_DIGITS, false), "-1.2E-10");
        assert_eq!(plain(0.0, SHOWN_DIGITS, true), "0");
    }

    #[test]
    fn negative_sections_can_be_red() {
        let shown = show(&Value::Number(-5.0), Some("#,##0;[Red]-#,##0"), true);
        assert_eq!(shown, Shown { text: "-5".to_owned(), tint: Some(Tint::Red) });
        assert_eq!(show(&Value::Number(5.0), Some("#,##0;[Red]-#,##0"), true).tint, None);
    }

    #[test]
    fn editing_shows_what_can_be_typed_back() {
        assert_eq!(editable(&Value::Number(46_380.0), Some("d mmm"), true), "24/12/2026");
        assert_eq!(show(&Value::Number(46_380.0), Some("dddd, d mmmm yyyy"), true).text, "Thứ Năm, 24 tháng 12 2026");
        assert_eq!(show(&Value::Number(46_380.0), Some("ddd d mmm"), true).text, "T5 24 thg 12");
        assert_eq!(editable(&Value::Number(0.085), Some("0%"), true), "8,5%");
        assert_eq!(editable(&Value::Number(1234.5), Some("#,##0"), true), "1234,5");
    }

    #[test]
    fn decimals_grow_and_shrink() {
        assert_eq!(with_decimals(Some("#,##0 \"₫\""), 1).as_deref(), Some("#,##0.0 \"₫\""));
        assert_eq!(with_decimals(Some("0.00%"), -1).as_deref(), Some("0.0%"));
        assert_eq!(with_decimals(None, 1).as_deref(), Some("#,##0.0"));
        assert_eq!(with_decimals(Some("@"), 1), None);
    }
}
