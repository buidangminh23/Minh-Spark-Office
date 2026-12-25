use crate::document::{Document, StepKind};
use crate::marks::MarkKind;
use crate::tree::Position;
use crate::Selection;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

const LONGEST: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trigger {
    pub query: String,
    start: usize,
}

pub fn folded(text: &str) -> String {
    text.to_lowercase().nfd().filter(|letter| !is_combining_mark(*letter)).map(|letter| if letter == 'đ' { 'd' } else { letter }).collect()
}

fn typed_after(text: &str, sign: char) -> Option<Trigger> {
    let start = text.rfind(sign)?;
    let query = &text[start + sign.len_utf8()..];
    let opens = text[..start].chars().next_back().is_none_or(char::is_whitespace);
    (opens && query.chars().count() <= LONGEST && query.chars().all(char::is_alphanumeric)).then(|| Trigger { query: query.to_owned(), start })
}

impl Document {
    pub(crate) fn before_caret(&self) -> Option<&str> {
        let (_, node) = self.leaf().filter(|_| self.selection.is_empty())?;
        let in_code = self.in_code() || self.typing_marks().has(MarkKind::Code);
        node.inline().filter(|_| !in_code).map(|inline| &inline.text[..self.selection.head.offset])
    }

    pub fn trigger(&self, sign: char) -> Option<Trigger> {
        typed_after(self.before_caret()?, sign)
    }

    pub fn drop_trigger(&mut self, trigger: &Trigger) {
        let head = self.selection.head.clone();
        self.transact(StepKind::Other, |document| {
            document.select(Selection { anchor: Position::new(head.path.clone(), trigger.start), head });
            document.delete_selection();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::BlockStyle;
    use crate::tests::{paragraphs, place, undone};

    #[test]
    fn a_sign_after_a_space_opens_the_menu() {
        let query = |text: &str| typed_after(text, '/').map(|trigger| trigger.query);
        assert_eq!((query("/"), query("a /tiêu"), query("/h1")), (Some(String::new()), Some("tiêu".into()), Some("h1".into())));
        assert_eq!((query("a/b"), query("/a b"), query("abc")), (None, None, None));
        assert_eq!(query(&format!("/{}", "a".repeat(21))), None);
        assert_eq!(folded("Đường kẻ ngang"), "duong ke ngang");
    }

    #[test]
    fn the_typed_sign_goes_away_with_the_action_in_one_step() {
        let mut document = paragraphs(&["x /h1"]);
        let before = document.bytes().unwrap();
        place(&mut document, &[0], 5);
        let trigger = document.trigger('/').unwrap();
        let revision = document.revision();
        document.drop_trigger(&trigger);
        document.set_block_style(&BlockStyle::Heading(1));
        document.fuse_since(revision);
        assert_eq!(document.blocks()[0].inline().unwrap().text, "x ");
        assert!(document.undo() && !document.can_undo());
        undone(&mut document, &before);
        assert!(document.redo());
        assert_eq!((document.blocks()[0].kind.name(), document.blocks()[0].inline().unwrap().text.as_str()), ("heading", "x "));
    }

    #[test]
    fn code_has_no_quick_menu() {
        let mut document = paragraphs(&["/a"]);
        document.set_block_style(&BlockStyle::Code);
        place(&mut document, &[0], 2);
        assert_eq!(document.trigger('/'), None);
    }
}
