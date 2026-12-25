use crate::document::{Document, Selection};
use crate::tree::Position;
use std::ops::Range;

fn runs(text: &str) -> Vec<Range<usize>> {
    let mut found: Vec<Range<usize>> = Vec::new();
    for (at, letter) in text.char_indices().filter(|(_, letter)| letter.is_alphanumeric()) {
        let end = at + letter.len_utf8();
        match found.last_mut().filter(|last| last.end == at) {
            Some(last) => last.end = end,
            None => found.push(at..end),
        }
    }
    found
}

pub fn like(source: &str, word: &str) -> String {
    let mut letters = source.chars();
    if !letters.next().is_some_and(char::is_uppercase) {
        return word.to_owned();
    }
    if letters.next().is_some() && source.to_uppercase() == source {
        return word.to_uppercase();
    }
    let mut rest = word.chars();
    rest.next().into_iter().flat_map(char::to_uppercase).chain(rest).collect()
}

impl Document {
    pub fn known_word(&self, is_known: impl Fn(&str) -> bool) -> Option<(String, Selection)> {
        let (start, end) = self.selection().ordered();
        let (path, node) = self.leaf()?;
        let text = &node.inline()?.text;
        if start.path != end.path {
            return None;
        }
        let words = runs(text);
        let at = words.iter().position(|word| word.start <= start.offset && word.end >= start.offset)?;
        let pair = |first: usize| {
            let (one, two) = (words.get(first)?, words.get(first + 1)?);
            text[one.end..two.start].chars().all(char::is_whitespace).then_some(one.start..two.end)
        };
        let choices = [pair(at), at.checked_sub(1).and_then(pair), Some(words[at].clone())];
        let range = choices.into_iter().flatten().find(|range| is_known(&text[range.clone()]))?;
        let place = |offset| Position::new(path.clone(), offset);
        Some((text[range.clone()].to_owned(), Selection { anchor: place(range.start), head: place(range.end) }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::paragraphs;

    #[test]
    fn capitals_follow_the_word_being_replaced() {
        assert_eq!((like("tốt", "giỏi"), like("Tốt", "đúng"), like("TỐT", "giỏi")), ("giỏi".into(), "Đúng".into(), "GIỎI".into()));
        assert_eq!(like("Ý", "ước"), "Ước");
    }

    #[test]
    fn a_pair_of_words_wins_over_one() {
        let mut document = paragraphs(&["Việc này quan trọng lắm"]);
        let known = |word: &str| ["quan", "quan trọng"].contains(&word);
        let at = "Việc này quan tr".len();
        document.select(Selection::caret(Position::new(vec![0], at)));
        assert_eq!(document.known_word(known).unwrap().0, "quan trọng");
        document.select(Selection::caret(Position::new(vec![0], 1)));
        assert!(document.known_word(known).is_none());
    }
}
