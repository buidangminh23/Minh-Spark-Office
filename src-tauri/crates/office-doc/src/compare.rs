use crate::document::Document;
use crate::tree::{self, Path};

const MOST_TOKENS: usize = 4000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Same,
    Added,
    Removed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Part {
    side: Side,
    text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Difference {
    pub side: Side,
    pub text: String,
    pub path: Path,
}

fn tidy(text: &str) -> String {
    text.lines().map(|line| line.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

fn tokens(text: &str) -> Vec<&str> {
    text.split_inclusive([' ', '\n']).flat_map(|piece| {
        let word = piece.trim_end_matches([' ', '\n']);
        [word, &piece[word.len()..]]
    }).filter(|token| !token.is_empty()).collect()
}

fn push(parts: &mut Vec<Part>, side: Side, text: &str) {
    if text.is_empty() {
        return;
    }
    match parts.last_mut().filter(|part| part.side == side) {
        Some(part) => part.text.push_str(text),
        None => parts.push(Part { side, text: text.to_owned() }),
    }
}

fn common_lengths(before: &[&str], after: &[&str]) -> Vec<u16> {
    let wide = after.len() + 1;
    let mut lengths = vec![0; (before.len() + 1) * wide];
    for row in (0..before.len()).rev() {
        for column in (0..after.len()).rev() {
            lengths[row * wide + column] = if before[row] == after[column] { lengths[(row + 1) * wide + column + 1] + 1 } else { lengths[(row + 1) * wide + column].max(lengths[row * wide + column + 1]) };
        }
    }
    lengths
}

fn middle(parts: &mut Vec<Part>, before: &[&str], after: &[&str]) {
    if before.len() > MOST_TOKENS || after.len() > MOST_TOKENS {
        push(parts, Side::Removed, &before.concat());
        return push(parts, Side::Added, &after.concat());
    }
    let (lengths, wide) = (common_lengths(before, after), after.len() + 1);
    let (mut row, mut column) = (0, 0);
    while row < before.len() && column < after.len() {
        if before[row] == after[column] {
            push(parts, Side::Same, before[row]);
            (row, column) = (row + 1, column + 1);
        } else if lengths[(row + 1) * wide + column] >= lengths[row * wide + column + 1] {
            push(parts, Side::Removed, before[row]);
            row += 1;
        } else {
            push(parts, Side::Added, after[column]);
            column += 1;
        }
    }
    push(parts, Side::Removed, &before[row..].concat());
    push(parts, Side::Added, &after[column..].concat());
}

fn compare_text(before: &str, after: &str) -> Vec<Part> {
    let (before, after) = (tidy(before), tidy(after));
    let (before, after) = (tokens(&before), tokens(&after));
    let head = before.iter().zip(&after).take_while(|(old, new)| old == new).count();
    let (old, new) = (&before[head..], &after[head..]);
    let tail = old.iter().rev().zip(new.iter().rev()).take_while(|(old, new)| old == new).count();
    let mut parts = Vec::new();
    push(&mut parts, Side::Same, &before[..head].concat());
    middle(&mut parts, &old[..old.len() - tail], &new[..new.len() - tail]);
    push(&mut parts, Side::Same, &old[old.len() - tail..].concat());
    parts
}

fn blank_lines(text: &str) -> usize {
    text.chars().take_while(|letter| letter.is_whitespace()).filter(|letter| *letter == '\n').count()
}

impl Document {
    fn paragraphs(&self) -> Vec<(Path, String)> {
        let start = tree::edge_of(self.blocks(), true).unwrap_or_default();
        let leaves = tree::leaves(self.blocks(), &start, &[usize::MAX]);
        leaves.filter_map(|(path, node)| Some((path, node.inline()?.words().split_whitespace().collect::<Vec<_>>().join(" ")))).filter(|line| !line.1.is_empty()).collect()
    }

    pub fn words_by_line(&self) -> String {
        self.paragraphs().into_iter().map(|line| line.1).collect::<Vec<_>>().join("\n")
    }

    pub fn differences_from(&self, older: &str) -> Vec<Difference> {
        let lines = self.paragraphs();
        let newer: Vec<&str> = lines.iter().map(|line| line.1.as_str()).collect();
        let mut line = 0;
        let mut found = Vec::new();
        for part in compare_text(older, &newer.join("\n")) {
            let at = line + if part.side == Side::Added { blank_lines(&part.text) } else { 0 };
            if part.side != Side::Same && !part.text.trim().is_empty() {
                let path = lines.get(at).or(lines.last()).map(|line| line.0.clone()).unwrap_or_default();
                found.push(Difference { side: part.side, text: part.text.trim().to_owned(), path });
            }
            if part.side != Side::Removed {
                line += part.text.matches('\n').count();
            }
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::{compare_text, Side, MOST_TOKENS};

    fn shown(before: &str, after: &str) -> String {
        compare_text(before, after).iter().map(|part| match part.side {
            Side::Same => part.text.clone(),
            Side::Added => format!("[+{}]", part.text),
            Side::Removed => format!("[-{}]", part.text),
        }).collect()
    }

    #[test]
    fn only_changed_words_are_marked() {
        assert_eq!(shown("một hai ba", "một  hai  ba\n\n"), "một hai ba");
        assert_eq!(shown("một hai ba", "một bốn ba"), "một [-hai][+bốn] ba");
        assert_eq!(shown("", "mới"), "[+mới]");
        assert_eq!(shown("a b c d", "a c d e"), "a [-b ]c d[+ e]");
    }

    #[test]
    fn very_long_changes_are_kept_whole() {
        let long = "x ".repeat(MOST_TOKENS);
        assert_eq!(compare_text(&long, "y").len(), 2);
    }
}
