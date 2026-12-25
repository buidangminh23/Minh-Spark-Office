const ROMAN_UPPER: &str = "IVXLCDM";
const ROMAN_LOWER: &str = "ivx";
const DASHES: [char; 3] = ['-', '–', '—'];
const TITLES: [&str; 14] = ["chương", "phần", "mục", "tiết", "điều", "khoản", "bài", "phụ lục", "chapter", "part", "section", "article", "unit", "appendix"];

fn digits(text: &str) -> usize {
    text.bytes().take_while(u8::is_ascii_digit).count()
}

fn dotted(text: &str) -> usize {
    let mut end = digits(text);
    while end > 0 && text[end..].starts_with('.') && digits(&text[end + 1..]) > 0 {
        end += 1 + digits(&text[end + 1..]);
    }
    end
}

fn run_of(text: &str, set: &str) -> usize {
    text.chars().take_while(|letter| set.contains(*letter)).count()
}

fn is_dash_between_spaces(text: &str) -> bool {
    let rest = text.trim_start();
    rest.len() < text.len() && rest.strip_prefix(DASHES).is_some_and(|rest| rest.starts_with(char::is_whitespace))
}

fn closes(text: &str) -> bool {
    text.starts_with(['.', ')', ':']) || is_dash_between_spaces(text)
}

fn is_numbered(text: &str) -> bool {
    let number = dotted(text);
    let letter = text.chars().next().filter(|letter| letter.is_alphabetic()).map_or(0, char::len_utf8);
    let ends = [number, digits(text), run_of(text, ROMAN_UPPER), run_of(text, ROMAN_LOWER), letter];
    let spaced = number > digits(text) && text[number..].starts_with(char::is_whitespace);
    spaced || ends.into_iter().any(|end| end > 0 && closes(&text[end..]))
}

fn is_titled(text: &str) -> bool {
    let lower = text.to_lowercase();
    TITLES.iter().filter_map(|title| lower.strip_prefix(title)).any(|rest| {
        let number = rest.trim_start();
        let ends = [dotted(number), run_of(number, &ROMAN_UPPER.to_lowercase()), usize::from(number.starts_with(|letter: char| letter.is_ascii_lowercase()))];
        number.len() < rest.len() && ends.into_iter().any(|end| end > 0 && (closes(&number[end..]) || number[end..].trim().is_empty()))
    })
}

pub fn has_typed_number(text: &str) -> bool {
    let text = text.trim_start();
    is_numbered(text) || is_titled(text)
}
