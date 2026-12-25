use super::attrs::Attrs;
use super::build::{paragraph, pieces, run, valued};
use super::parts::rooted;
use super::Writer;
use crate::xml::Element;

#[derive(Debug)]
pub struct Shelf {
    pub kind: &'static str,
    pub notes: Vec<Element>,
    pub next: i64,
}

impl Shelf {
    pub fn new(kind: &'static str, last: i64) -> Self {
        Self { kind, notes: Vec::new(), next: last.max(0) + 1 }
    }

    pub fn separators(&self) -> [Element; 2] {
        let note = |id: &str, kind: &str, mark: &str| {
            let inner = paragraph(Element::new("w:pPr"), [run(None, [Element::new(mark)])]);
            Element::new(&format!("w:{}", self.kind)).with("w:type", kind).with("w:id", id).holding(inner)
        };
        [note("-1", "separator", "w:separator"), note("0", "continuationSeparator", "w:continuationSeparator")]
    }

    pub fn document(self) -> Element {
        rooted(&format!("w:{}s", self.kind)).holding_all(self.separators()).holding_all(self.notes)
    }
}

impl Writer<'_> {
    pub fn note(&mut self, attrs: Attrs<'_>) -> Element {
        let end = attrs.text("kind") == "end";
        let (reference, story) = if end { ("EndnoteReference", "EndnoteText") } else { ("FootnoteReference", "FootnoteText") };
        let kind = if end { "endnote" } else { "footnote" };
        let mark = self.styled_run(reference, Element::new(&format!("w:{kind}Ref")));
        let look = Element::new("w:pPr").holding(valued("w:pStyle", self.style_id(story)));
        let text = run(None, pieces(&format!(" {}", attrs.text("text")), false));
        let shelf = if end { &mut self.ends } else { &mut self.feet };
        let id = shelf.next.to_string();
        shelf.next += 1;
        shelf.notes.push(Element::new(&format!("w:{kind}")).with("w:id", &id).holding(paragraph(look, [mark, text])));
        self.styled_run(reference, Element::new(&format!("w:{kind}Reference")).with("w:id", id))
    }
}
