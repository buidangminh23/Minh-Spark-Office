use crate::document::{Document, StepKind};
use crate::inline::Inline;
use crate::prepare::same_size;
use crate::tree::{Path, Position};
use crate::Selection;
use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextCase {
    Sentence,
    Lower,
    Upper,
    Title,
    Toggle,
}

impl TextCase {
    pub const ALL: [(Self, &'static str); 5] =
        [(Self::Sentence, "Viết hoa đầu câu."), (Self::Lower, "chữ thường"), (Self::Upper, "CHỮ IN HOA"), (Self::Title, "Viết Hoa Mỗi Từ"), (Self::Toggle, "đẢO cHỮ hOA")];
    pub const TURNS: [Self; 3] = [Self::Upper, Self::Lower, Self::Title];
}

fn upper(letter: char) -> char {
    same_size(letter, letter.to_uppercase())
}

fn lower(letter: char) -> char {
    same_size(letter, letter.to_lowercase())
}

#[derive(Clone, Copy, PartialEq)]
enum Spot {
    Start,
    Stop,
    Inside,
}

impl Spot {
    fn after(self, letter: char) -> Self {
        match letter {
            '.' | '!' | '?' => Self::Stop,
            _ if letter.is_whitespace() && self != Self::Inside => Self::Start,
            _ => Self::Inside,
        }
    }
}

fn cased(text: &str, case: TextCase) -> String {
    let (mut spot, mut in_word) = (Spot::Start, false);
    let change = |letter: char| {
        let raised = match case {
            TextCase::Upper => true,
            TextCase::Lower => false,
            TextCase::Title => !in_word,
            TextCase::Sentence => spot == Spot::Start,
            TextCase::Toggle => letter != upper(letter),
        };
        spot = spot.after(letter);
        in_word = letter.is_alphabetic();
        if raised { upper(letter) } else { lower(letter) }
    };
    text.chars().map(change).collect()
}

impl Document {
    pub fn change_case(&mut self, case: TextCase) -> bool {
        if self.selection.is_empty() {
            return false;
        }
        let kept = self.selection.clone();
        self.transact(StepKind::Other, |document| {
            for (path, range) in document.covered_ranges().into_iter().rev() {
                document.recase(&path, range, case);
            }
            document.select(kept);
        });
        true
    }

    fn recase(&mut self, path: &Path, range: Range<usize>, case: TextCase) {
        let Some(inline) = crate::tree::node_at(&self.blocks, path).and_then(|node| node.inline()) else { return };
        let old = &inline.text[range.clone()];
        let new = cased(old, case);
        if new == old {
            return;
        }
        if self.is_tracking() {
            return self.recase_tracked(path, range, &new);
        }
        self.edit_leaf(path, |node| {
            if let Some(inline) = node.inline_mut() {
                inline.text.replace_range(range, &new);
            }
        });
    }

    fn recase_tracked(&mut self, path: &Path, whole: Range<usize>, new: &str) {
        let Some(inline) = crate::tree::node_at(&self.blocks, path).and_then(|node| node.inline()).cloned() else { return };
        let part = |range: &Range<usize>| range.start.max(whole.start)..range.end.min(whole.end);
        let runs: Vec<_> = inline.ranges().map(|(range, run)| (part(&range), run.marks.clone())).filter(|(range, _)| !range.is_empty()).collect();
        for (range, marks) in runs.into_iter().rev() {
            let text = &new[range.start - whole.start..range.end - whole.start];
            if inline.text[range.clone()] != *text {
                let place = |offset| Position::new(path.clone(), offset);
                self.select(Selection { anchor: place(range.start), head: place(range.end) });
                self.delete_selection();
                self.insert_inline(Inline::plain(text, marks));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::marks::MarkKind;
    use crate::tests::{paragraphs, place, select, shape};

    #[test]
    fn the_five_cases_match_the_web_editor() {
        let changed = |text: &str| TextCase::ALL.map(|(case, _)| cased(text, case));
        assert_eq!(changed("đơn GIÁ. vật tư: 5m2"), ["Đơn giá. Vật tư: 5m2", "đơn giá. vật tư: 5m2", "ĐƠN GIÁ. VẬT TƯ: 5M2", "Đơn Giá. Vật Tư: 5M2", "ĐƠN giá. VẬT TƯ: 5M2"]);
        assert_eq!(cased("a.b? c", TextCase::Sentence), "A.b? C");
    }

    #[test]
    fn a_picked_part_changes_in_one_step_and_keeps_its_marks() {
        let mut document = paragraphs(&["xin chào bạn", "hai dòng"]);
        select(&mut document, (&[0], 4), (&[0], 8));
        document.toggle(MarkKind::Bold);
        let before = document.bytes().unwrap();
        select(&mut document, (&[0], 0), (&[1], 3));
        assert!(document.change_case(TextCase::Upper));
        assert!(shape(&document).contains("XIN CHÀO BẠN") && shape(&document).contains("HAI dòng"));
        let runs = document.blocks()[0].inline().unwrap().runs.iter().map(|run| run.marks.has(MarkKind::Bold)).collect::<Vec<_>>();
        assert_eq!(runs, [false, true, false]);
        assert!(!document.selection().is_empty());
        assert!(document.undo());
        assert_eq!(document.bytes().unwrap(), before);
        place(&mut document, &[0], 2);
        assert!(!document.change_case(TextCase::Lower));
    }

    #[test]
    fn a_tracked_change_keeps_the_old_words() {
        let mut document = paragraphs(&["abc"]);
        document.set_tracking(Some("Nguyễn Văn A"));
        document.select_all();
        document.change_case(TextCase::Upper);
        assert_eq!(document.changes().len(), 2);
    }
}
