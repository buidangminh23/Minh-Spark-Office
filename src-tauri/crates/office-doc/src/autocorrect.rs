use crate::document::Document;
use crate::inline::{BREAK, OBJECT};
use crate::mathwords::MATH_WORDS;
use crate::tree::{node_at, Position};
use crate::Selection;
use std::ops::Range;

const SYMBOLS: [(&str, &str); 11] =
    [("--", "—"), ("...", "…"), ("(c)", "©"), ("(r)", "®"), ("(tm)", "™"), ("->", "→"), ("<-", "←"), ("=>", "⇒"), ("!=", "≠"), ("<=", "≤"), (">=", "≥")];
const SHARES: [(&str, &str); 3] = [("1/2", "½ "), ("1/4", "¼ "), ("3/4", "¾ ")];
const POWERS: [char; 11] = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹', 'ⁿ'];
const ADDRESSES: [&str; 3] = ["@", "://", "www."];
const OPENERS: &str = "([{“‘—–-";
const ENDS_WORD: &str = ".,;:!?)";
const BEFORE_WORD: &str = "(“\"";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Autocorrect {
    pub enabled: bool,
    pub capitals: bool,
    pub symbols: bool,
    pub math: bool,
    pub powers: bool,
    pub quotes: bool,
    pub shorthand: bool,
    pub words: Vec<(String, String)>,
}

impl Default for Autocorrect {
    fn default() -> Self {
        Self { enabled: true, capitals: true, symbols: true, math: true, powers: true, quotes: false, shorthand: true, words: Vec::new() }
    }
}

type Rule = fn(&str) -> Option<Fix>;

struct Fix {
    range: Range<usize>,
    text: String,
}

fn is_gap(letter: char) -> bool {
    letter.is_whitespace() && letter != BREAK
}

fn is_in_math(text: &str) -> bool {
    let (mut open, mut letters) = (false, text.chars());
    while let Some(letter) = letters.next() {
        match letter {
            '\\' => drop(letters.next()),
            '$' => open = !open,
            _ => {}
        }
    }
    open
}

fn token(text: &str) -> &str {
    let start = text.char_indices().rev().take_while(|(_, letter)| !letter.is_whitespace() && *letter != OBJECT).last();
    start.map_or("", |(at, _)| &text[at..])
}

fn is_address(token: &str) -> bool {
    token.contains("://") || token.contains('@') || token.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("www."))
}

fn ending(text: &str, end: &str) -> Option<usize> {
    let start = text.len().checked_sub(end.len())?;
    text.get(start..)?.eq_ignore_ascii_case(end).then_some(start)
}

fn spaced(text: &str) -> Option<&str> {
    let last = text.chars().next_back().filter(|letter| is_gap(*letter))?;
    Some(&text[..text.len() - last.len_utf8()])
}

fn symbol(text: &str) -> Option<Fix> {
    let sign = SYMBOLS.iter().find_map(|(from, to)| Some((ending(text, from)?, *to)));
    let share = || {
        let bare = spaced(text)?;
        let (start, to) = SHARES.iter().find_map(|(from, to)| Some((ending(bare, from)?, *to)))?;
        bare[..start].chars().next_back().is_none_or(|before| is_gap(before) || before == '(').then_some((start, to))
    };
    let (start, to) = sign.or_else(share)?;
    (!is_address(token(&text[..start]))).then(|| Fix { range: start..text.len(), text: to.to_owned() })
}

fn math_word(text: &str) -> Option<Fix> {
    let bare = spaced(text)?;
    let word = &bare[bare.trim_end_matches(|letter: char| letter.is_ascii_alphabetic()).len()..];
    let start = bare.len() - word.len();
    let sign = MATH_WORDS.iter().find(|entry| entry.0 == word)?.1;
    bare[..start].ends_with('\\').then(|| Fix { range: start - 1..text.len(), text: format!("{sign} ") })
}

fn power(text: &str) -> Option<Fix> {
    let bare = spaced(text)?;
    let last = bare.chars().next_back()?;
    let raised = if last == 'n' { POWERS[10] } else { POWERS[last.to_digit(10)? as usize] };
    let start = ending(&bare[..bare.len() - 1], "^")?;
    let base = bare[..start].chars().next_back()?;
    let holds = base.is_alphabetic() || base.is_ascii_digit() || matches!(base, ')' | ']');
    holds.then(|| Fix { range: start..text.len(), text: format!("{raised} ") })
}

fn capital(text: &str) -> Option<Fix> {
    let last = text.chars().next_back().filter(|letter| letter.is_lowercase())?;
    let start = text.len() - last.len_utf8();
    let opens = start == 0 || spaced(&text[..start]).is_some_and(|bare| bare.ends_with(['.', '!', '?']));
    opens.then(|| Fix { range: start..text.len(), text: last.to_uppercase().collect() })
}

fn quote(text: &str) -> Option<Fix> {
    let pair = match text.chars().next_back()? {
        '"' => ("“", "”"),
        '\'' => ("‘", "’"),
        _ => return None,
    };
    let start = text.len() - 1;
    let opens = text[..start].chars().next_back().is_none_or(|before| before.is_whitespace() || OPENERS.contains(before));
    Some(Fix { range: start..text.len(), text: if opens { pair.0 } else { pair.1 }.to_owned() })
}

impl Autocorrect {
    fn shortened(&self, text: &str) -> Option<Fix> {
        let last = text.chars().next_back().filter(|letter| is_gap(*letter) || ENDS_WORD.contains(*letter))?;
        let bare = &text[..text.len() - last.len_utf8()];
        self.words.iter().find_map(|(from, to)| {
            let start = bare.strip_suffix(from.as_str()).filter(|_| !from.is_empty())?.len();
            let whole = bare[..start].chars().next_back().is_none_or(|before| is_gap(before) || BEFORE_WORD.contains(before));
            whole.then(|| Fix { range: start..bare.len(), text: to.clone() })
        })
    }

    fn fix(&self, text: &str) -> Option<Fix> {
        let rules: [(bool, Rule); 4] = [(self.symbols, symbol), (self.math, math_word), (self.powers, power), (self.quotes, quote)];
        let short = self.shorthand.then(|| self.shortened(text)).flatten();
        short.or_else(|| rules.iter().filter(|rule| rule.0).find_map(|rule| rule.1(text).filter(|fix| !is_in_math(&text[..fix.range.start]))))
    }
}

impl Document {
    pub fn autocorrect(&mut self, rules: &Autocorrect) -> bool {
        if !rules.enabled || self.page().json("autocorrect") == Some(false.into()) {
            return false;
        }
        let Some(text) = self.before_caret().map(str::to_owned) else { return false };
        if let Some(fix) = rules.fix(&text) {
            self.correct(fix);
            return true;
        }
        rules.capitals && (self.raise(&text) || self.lower_address(&text))
    }

    fn raise(&mut self, text: &str) -> bool {
        let Some(fix) = capital(text).filter(|fix| !is_in_math(&text[..fix.range.start])) else { return false };
        self.capital = Some(Position::new(self.selection.head.path.clone(), fix.range.start));
        self.correct(fix);
        true
    }

    fn lower_address(&mut self, text: &str) -> bool {
        let Some(start) = ADDRESSES.iter().find_map(|end| ending(text, end)) else { return false };
        let at = Position::new(self.selection.head.path.clone(), start - token(&text[..start]).len());
        if self.capital.as_ref() != Some(&at) || is_in_math(&text[..start]) {
            return false;
        }
        self.capital = None;
        let Some(letter) = text[at.offset..].chars().next().filter(|letter| letter.is_uppercase()) else { return false };
        self.correct(Fix { range: at.offset..at.offset + letter.len_utf8(), text: letter.to_lowercase().collect() });
        true
    }

    fn correct(&mut self, fix: Fix) {
        let head = self.selection.head.clone();
        let behind = node_at(&self.blocks, &head.path).and_then(|node| node.inline()).map_or(0, |inline| inline.len() - head.offset);
        let place = |offset| Position::new(head.path.clone(), offset);
        let wrong = Selection { anchor: place(fix.range.start), head: place(fix.range.end) };
        self.as_one(|document| {
            document.replace(&wrong, &fix.text);
            let end = node_at(&document.blocks, &head.path).and_then(|node| node.inline()).map_or(0, |inline| inline.len() - behind);
            document.place(head.path, end);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::BlockStyle;
    use crate::tests::paragraphs;

    fn typed_with(text: &str, rules: &Autocorrect) -> String {
        let mut document = paragraphs(&[""]);
        for letter in text.chars() {
            document.type_text(&letter.to_string());
            document.autocorrect(rules);
        }
        document.blocks()[0].inline().unwrap().text.clone()
    }

    fn typed(text: &str) -> String {
        typed_with(text, &Autocorrect::default())
    }

    #[test]
    fn symbols_fractions_powers_and_math_words_appear_while_typing() {
        assert_eq!(typed("A -- b... (c) (TM) x -> y <= z != t"), "A — b… © ™ x → y ≤ z ≠ t");
        assert_eq!(typed("A 1/2 (3/4 ) 11/2 "), "A ½ (¾ ) 11/2 ");
        assert_eq!(typed("M^2 x^n a^b \\alpha \\Omega \\none "), "M² xⁿ a^b α Ω \\none ");
        assert_eq!(typed("Mở $a -> b^2 "), "Mở $a -> b^2 ");
    }

    #[test]
    fn sentences_start_with_a_capital_but_addresses_do_not() {
        assert_eq!(typed("xin chào. bạn khoẻ? tốt"), "Xin chào. Bạn khoẻ? Tốt");
        assert_eq!(typed("tên@example.com"), "tên@example.com");
        assert_eq!(typed("https://example.com/a--b"), "https://example.com/a--b");
        assert_eq!(typed("www.example.com"), "www.example.com");
    }

    #[test]
    fn quotes_and_own_words_follow_their_switches() {
        let rules = Autocorrect { quotes: true, words: vec![("ctcp".into(), "Công ty cổ phần".into())], ..Autocorrect::default() };
        assert_eq!(typed_with("A \"b\" ('c')", &rules), "A “b” (‘c’)");
        assert_eq!(typed_with("A ctcp, xctcp ctcp ", &rules), "A Công ty cổ phần, xctcp Công ty cổ phần ");
        assert_eq!(typed("A \"b\""), "A \"b\"");
        assert_eq!(typed_with("a -- b", &Autocorrect { enabled: false, ..rules }), "a -- b");
    }

    #[test]
    fn one_undo_takes_back_only_the_correction() {
        let mut document = paragraphs(&["A "]);
        document.select(Selection::caret(Position::new(vec![0], 2)));
        for letter in ["-", ">"] {
            document.type_text(letter);
            document.autocorrect(&Autocorrect::default());
        }
        let text = |document: &Document| document.blocks()[0].inline().unwrap().text.clone();
        assert_eq!((text(&document), document.selection().head.offset), ("A →".into(), 5));
        assert!(document.undo());
        assert_eq!((text(&document), document.selection().head.offset), ("A ->".into(), 4));
    }

    #[test]
    fn code_and_a_document_with_the_switch_off_stay_as_typed() {
        let mut document = paragraphs(&[""]);
        document.set_page("autocorrect", &false.into());
        document.type_text("a");
        assert!(!document.autocorrect(&Autocorrect::default()));
        document.set_page("autocorrect", &serde_json::Value::Null);
        document.set_block_style(&BlockStyle::Code);
        assert!(!document.autocorrect(&Autocorrect::default()));
    }
}
