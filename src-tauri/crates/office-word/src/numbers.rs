const ROMAN: [(i64, &str); 13] = [(1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")];
const LETTERS: i64 = 26;
const MAX_LETTERS: usize = 40;
const MAX_ROMAN: i64 = 100_000;
const MAX_GUESS: i64 = 1000;
const FORMATS: [(&str, &str); 7] = [
    ("decimal", "decimal"),
    ("decimalZero", "decimal-leading-zero"),
    ("lowerLetter", "lower-alpha"),
    ("upperLetter", "upper-alpha"),
    ("lowerRoman", "lower-roman"),
    ("upperRoman", "upper-roman"),
    ("none", "none"),
];

pub fn css_format(word: &str) -> &'static str {
    FORMATS.iter().find(|entry| entry.0 == word).map_or("decimal", |entry| entry.1)
}

pub fn word_format(css: &str) -> &'static str {
    FORMATS.iter().find(|entry| entry.1 == css).map_or("decimal", |entry| entry.0)
}

fn roman(value: i64) -> String {
    let mut rest = value;
    let mut out = String::new();
    for (size, digits) in ROMAN {
        while rest >= size {
            out.push_str(digits);
            rest -= size;
        }
    }
    out
}

fn letters(value: i64) -> String {
    let letter = char::from(b'a' + ((value - 1) % LETTERS) as u8);
    let count = (value - 1) / LETTERS + 1;
    letter.to_string().repeat((count as usize).min(MAX_LETTERS))
}

pub fn number_text(format: &str, value: i64) -> String {
    match format {
        "none" => String::new(),
        "decimal-leading-zero" => format!("{value:02}"),
        "lower-alpha" if value > 0 => letters(value),
        "upper-alpha" if value > 0 => letters(value).to_uppercase(),
        "lower-roman" if (1..MAX_ROMAN).contains(&value) => roman(value),
        "upper-roman" if (1..MAX_ROMAN).contains(&value) => roman(value).to_uppercase(),
        _ => value.to_string(),
    }
}

pub fn token_value(word_format: &str, token: &str) -> Option<i64> {
    if !token.is_empty() && token.bytes().all(|byte| byte.is_ascii_digit()) {
        return token.parse().ok();
    }
    let format = css_format(word_format);
    (1..=MAX_GUESS).find(|value| number_text(format, *value) == token)
}
