use crate::fields::Fields;
use crate::inline::{Inline, Piece, Run};
use crate::marks::Marks;
use crate::node::{Attrs, Body, Node};
use serde_json::Error;
use std::sync::Arc;

pub struct Writer(pub Vec<u8>);

impl Writer {
    fn raw(&mut self, text: &str) {
        self.0.extend_from_slice(text.as_bytes());
    }

    fn quoted(&mut self, text: &str) -> Result<(), Error> {
        serde_json::to_writer(&mut self.0, text)
    }

    pub fn key(&mut self, first: bool, key: &str) -> Result<(), Error> {
        self.raw(if first { "{" } else { "," });
        self.quoted(key)?;
        self.raw(":");
        Ok(())
    }

    pub fn close(&mut self) {
        self.raw("}");
    }

    pub fn fields(&mut self, fields: &Fields, mut special: impl FnMut(&mut Self, &str) -> Result<bool, Error>) -> Result<(), Error> {
        for (index, (key, value)) in fields.iter().enumerate() {
            self.key(index == 0, key)?;
            if !special(self, key)? {
                self.raw(value);
            }
        }
        self.raw(if fields.is_empty() { "{}" } else { "}" });
        Ok(())
    }

    fn open(&mut self, name: &str) -> Result<(), Error> {
        self.key(true, "type")?;
        self.quoted(name)
    }

    fn attrs(&mut self, attrs: &Attrs) -> Result<(), Error> {
        let Some(attrs) = attrs else { return Ok(()) };
        self.key(false, "attrs")?;
        self.fields(attrs, |_, _| Ok(false))
    }

    fn end(&mut self, rest: &Attrs) -> Result<(), Error> {
        for (key, value) in rest.iter().flat_map(|rest| rest.iter()) {
            self.key(false, key)?;
            self.raw(value);
        }
        self.close();
        Ok(())
    }

    fn list<T>(&mut self, items: impl Iterator<Item = T>, mut write: impl FnMut(&mut Self, T) -> Result<(), Error>) -> Result<(), Error> {
        self.raw("[");
        for (index, item) in items.enumerate() {
            if index > 0 {
                self.raw(",");
            }
            write(self, item)?;
        }
        self.raw("]");
        Ok(())
    }

    pub fn blocks(&mut self, blocks: &[Arc<Node>]) -> Result<(), Error> {
        self.list(blocks.iter(), |writer, node| writer.node(node))
    }

    fn node(&mut self, node: &Node) -> Result<(), Error> {
        self.open(node.kind.name())?;
        self.attrs(&node.attrs)?;
        match &node.body {
            Body::Blocks(children) => {
                self.key(false, "content")?;
                self.blocks(children)?;
            }
            Body::Text(inline) if !inline.runs.is_empty() => {
                self.key(false, "content")?;
                self.list(inline.ranges(), |writer, (range, run)| writer.run(inline, range, run))?;
            }
            _ => {}
        }
        self.end(&node.rest)
    }

    fn run(&mut self, inline: &Inline, range: std::ops::Range<usize>, run: &Run) -> Result<(), Error> {
        match &run.piece {
            Piece::Text => self.open("text")?,
            Piece::Break => self.open("hardBreak")?,
            Piece::Atom(atom) => {
                self.open(atom.kind.name())?;
                self.key(false, "attrs")?;
                self.fields(&atom.attrs, |_, _| Ok(false))?;
            }
            Piece::Image(picture) => {
                self.open("image")?;
                self.key(false, "attrs")?;
                self.fields(&picture.attrs, |_, _| Ok(false))?;
            }
        }
        self.marks(&run.marks)?;
        if run.piece == Piece::Text {
            self.key(false, "text")?;
            self.quoted(&inline.text[range])?;
        }
        self.end(&run.rest)
    }

    fn marks(&mut self, marks: &Marks) -> Result<(), Error> {
        if marks.is_empty() {
            return Ok(());
        }
        self.key(false, "marks")?;
        self.list(marks.iter(), |writer, mark| {
            writer.open(mark.kind.name())?;
            writer.attrs(&mark.attrs)?;
            writer.end(&mark.rest)
        })
    }
}
