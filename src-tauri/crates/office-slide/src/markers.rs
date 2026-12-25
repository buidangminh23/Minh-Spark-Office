const ROMAN: [(u32, &str); 13] = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
pub const NUMBERINGS: [(&str, &str); 6] = [("1.", "1. 2. 3."), ("1)", "1) 2) 3)"), ("I.", "I. II. III."), ("A.", "A. B. C."), ("a)", "a) b) c)"), ("i.", "i. ii. iii.")];
const LETTERS: u32 = 26;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bullet {
    Disc,
    Circle,
    Square,
    Check,
    Arrow,
    Number,
}

impl Bullet {
    pub fn read(id: Option<&str>) -> Self {
        match id {
            Some("circle") => Self::Circle,
            Some("square") => Self::Square,
            Some("check") => Self::Check,
            Some("arrow") => Self::Arrow,
            Some("number") => Self::Number,
            _ => Self::Disc,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Disc => "disc",
            Self::Circle => "circle",
            Self::Square => "square",
            Self::Check => "check",
            Self::Arrow => "arrow",
            Self::Number => "number",
        }
    }

    pub fn marker(self, format: Option<&str>, index: u32) -> String {
        match self {
            Self::Disc => "●".to_owned(),
            Self::Circle => "○".to_owned(),
            Self::Square => "■".to_owned(),
            Self::Check => "✔".to_owned(),
            Self::Arrow => "➤".to_owned(),
            Self::Number => numbered(format, index + 1),
        }
    }
}

fn numbered(format: Option<&str>, number: u32) -> String {
    let letter = |first: u8| char::from(first + ((number - 1) % LETTERS) as u8);
    match format {
        Some("1)") => format!("{number})"),
        Some("I.") => format!("{}.", roman(number)),
        Some("A.") => format!("{}.", letter(b'A')),
        Some("a)") => format!("{})", letter(b'a')),
        Some("i.") => format!("{}.", roman(number).to_lowercase()),
        _ => format!("{number}."),
    }
}

fn roman(mut number: u32) -> String {
    let mut text = String::new();
    for (value, letters) in ROMAN {
        while number >= value {
            text.push_str(letters);
            number -= value;
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_follow_the_chosen_format() {
        assert_eq!(Bullet::Number.marker(None, 2), "3.");
        assert_eq!(Bullet::Number.marker(Some("I."), 13), "XIV.");
        assert_eq!(Bullet::Number.marker(Some("a)"), 27), "b)");
    }
}
