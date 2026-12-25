use crate::error::SlideError;
use crate::fields::Fields;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextCase {
    Sentence,
    Lower,
    Upper,
    Capitalize,
    Toggle,
}

impl TextCase {
    pub const ALL: [(Self, &'static str); 5] =
        [(Self::Sentence, "Kiểu câu."), (Self::Lower, "chữ thường"), (Self::Upper, "CHỮ HOA"), (Self::Capitalize, "Viết Hoa Mỗi Từ"), (Self::Toggle, "đẢO cHỮ hOA")];
}

fn single(letter: char, mut other: impl Iterator<Item = char>) -> char {
    match (other.next(), other.next()) {
        (Some(changed), None) if changed.len_utf16() == letter.len_utf16() => changed,
        _ => letter,
    }
}

fn upper(letter: char) -> char {
    single(letter, letter.to_uppercase())
}

fn lower(letter: char) -> char {
    single(letter, letter.to_lowercase())
}

fn opens_word(before: Option<char>) -> bool {
    before.is_none_or(|letter| letter.is_whitespace() || "-(/\"'“".contains(letter))
}

pub fn changed_case(text: &str, case: TextCase) -> String {
    let (mut before, mut starts_sentence, mut has_ended) = (None, true, false);
    let change = |letter: char| {
        let changed = match case {
            TextCase::Lower => lower(letter),
            TextCase::Upper => upper(letter),
            TextCase::Capitalize if opens_word(before) => upper(letter),
            TextCase::Toggle if upper(letter) == letter => lower(letter),
            TextCase::Toggle => upper(letter),
            TextCase::Sentence if starts_sentence && letter.is_alphabetic() => upper(letter),
            TextCase::Capitalize | TextCase::Sentence => lower(letter),
        };
        starts_sentence = letter == '\n' || (letter.is_whitespace() && (starts_sentence || has_ended));
        has_ended = matches!(letter, '.' | '!' | '?');
        before = Some(letter);
        changed
    };
    text.chars().map(change).collect()
}

pub struct WordArt {
    pub id: &'static str,
    pub label: &'static str,
    color: Option<&'static str>,
    outline: Option<&'static str>,
    gradient: Option<&'static str>,
    glow: Option<&'static str>,
    shadow: Option<bool>,
}

const PLAIN: WordArt = WordArt { id: "", label: "", color: None, outline: None, gradient: None, glow: None, shadow: None };

pub const WORD_ARTS: [WordArt; 9] = [
    WordArt { id: "fill-dark", label: "Tô đậm, bóng nhẹ", color: Some("#1F2937"), shadow: Some(true), ..PLAIN },
    WordArt { id: "fill-orange", label: "Tô cam, viền trắng", color: Some("#D83B01"), outline: Some("#FFFFFF"), shadow: Some(true), ..PLAIN },
    WordArt { id: "outline-blue", label: "Viền xanh, nền trắng", color: Some("#FFFFFF"), outline: Some("#2563EB"), shadow: Some(false), ..PLAIN },
    WordArt { id: "gradient-sunset", label: "Chuyển sắc hoàng hôn", gradient: Some("linear-gradient(90deg,#F97316,#DB2777,#7C3AED)"), ..PLAIN },
    WordArt { id: "gradient-ocean", label: "Chuyển sắc đại dương", gradient: Some("linear-gradient(90deg,#0EA5E9,#2563EB,#1E3A8A)"), ..PLAIN },
    WordArt { id: "gold", label: "Kim loại vàng", gradient: Some("linear-gradient(180deg,#FDE68A,#D97706 55%,#92400E)"), outline: Some("#78350F"), ..PLAIN },
    WordArt { id: "glow-cyan", label: "Phát sáng xanh", color: Some("#0F172A"), glow: Some("#22D3EE"), ..PLAIN },
    WordArt { id: "neon-pink", label: "Neon hồng", color: Some("#FFFFFF"), glow: Some("#EC4899"), outline: Some("#EC4899"), ..PLAIN },
    WordArt { id: "silver", label: "Bạc phản chiếu", gradient: Some("linear-gradient(180deg,#F8FAFC,#94A3B8 50%,#334155)"), shadow: Some(true), ..PLAIN },
];

impl WordArt {
    pub fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        for (key, value) in [("textOutline", self.outline), ("textGradient", self.gradient), ("textGlow", self.glow)] {
            match value {
                Some(value) => fields.set(key, value)?,
                None => fields.remove(key),
            }
        }
        if let Some(color) = self.color {
            fields.set("color", color)?;
        }
        if let Some(shadow) = self.shadow {
            fields.set("textShadow", &shadow)?;
        }
        fields.set("wordArt", self.id)?;
        fields.set("fontWeight", "bold")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_change_like_the_web_does() {
        let text = "xin CHÀO bạn. hẹn gặp-lại";
        let cases = [
            (TextCase::Sentence, "Xin chào bạn. Hẹn gặp-lại"),
            (TextCase::Lower, "xin chào bạn. hẹn gặp-lại"),
            (TextCase::Upper, "XIN CHÀO BẠN. HẸN GẶP-LẠI"),
            (TextCase::Capitalize, "Xin Chào Bạn. Hẹn Gặp-Lại"),
            (TextCase::Toggle, "XIN chào BẠN. HẸN GẶP-LẠI"),
        ];
        for (case, wanted) in cases {
            assert_eq!(changed_case(text, case), wanted);
        }
    }
}
