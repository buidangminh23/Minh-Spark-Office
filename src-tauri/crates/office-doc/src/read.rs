use crate::atom::{Atom, AtomKind};
use crate::error::DocError;
use crate::fields::Fields;
use crate::inline::{Inline, Picture, Piece, BREAK, OBJECT};
use crate::marks::{Mark, MarkKind, Marks};
use crate::node::{Attrs, Blocks, Body, Kind, Node};
use crate::support::{self, Found, Missing};
use serde_json::value::RawValue;
use std::collections::HashMap;
use std::sync::Arc;

const DEEPEST: usize = 48;
const NODE_KEYS: [&str; 5] = ["type", "attrs", "content", "marks", "text"];

#[derive(Default)]
pub struct Reader {
    pub found: Found,
    attrs: HashMap<(Option<Kind>, Box<str>), Arc<Fields>>,
    marks: HashMap<Box<str>, Marks>,
}

pub fn list(raw: Option<&str>) -> Result<Vec<Box<RawValue>>, DocError> {
    match raw {
        None | Some("null") => Ok(Vec::new()),
        Some(raw) => Ok(serde_json::from_str(raw)?),
    }
}

fn others(fields: &Fields, known: &[&str]) -> Attrs {
    let mut rest = Fields::default();
    for (key, value) in fields.iter().filter(|field| !known.contains(&field.0)) {
        rest.put(key, RawValue::from_string(value.to_owned()).ok()?);
    }
    (!rest.is_empty()).then(|| Arc::new(rest))
}

impl std::hash::Hash for Kind {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.name().hash(state);
    }
}

impl Reader {
    fn attrs(&mut self, kind: Option<Kind>, raw: Option<&str>) -> Result<Attrs, DocError> {
        let Some(raw) = raw.filter(|raw| *raw != "null") else { return Ok(None) };
        let key = (kind, Box::from(raw));
        if let Some(known) = self.attrs.get(&key) {
            return Ok(Some(known.clone()));
        }
        let fields = Arc::new(Fields::parse(raw)?);
        if kind.is_some() {
            support::check_block(&fields, &mut self.found);
        }
        self.attrs.insert(key, fields.clone());
        Ok(Some(fields))
    }

    pub fn blocks(&mut self, parent: Option<Kind>, raw: Option<&str>, depth: usize) -> Result<Blocks, DocError> {
        let mut blocks = Vec::new();
        for item in list(raw)? {
            let Some(node) = self.block(item.get(), depth)? else { continue };
            if !parent.unwrap_or(Kind::Quote).holds(node.kind) {
                self.found.insert(Missing::Structure);
            }
            blocks.push(node);
        }
        Ok(blocks)
    }

    fn block(&mut self, raw: &str, depth: usize) -> Result<Option<Arc<Node>>, DocError> {
        let fields = Fields::parse(raw)?;
        let name = fields.text("type").unwrap_or_default();
        let Some(kind) = Kind::parse(&name).filter(|_| depth < DEEPEST) else {
            self.found.insert(if name == "text" || depth >= DEEPEST { Missing::Structure } else { support::unknown_node(&name) });
            return Ok(None);
        };
        let attrs = self.attrs(Some(kind), fields.raw("attrs"))?;
        let body = self.body(kind, fields.raw("content"), depth)?;
        let node = Node { kind, attrs, rest: others(&fields, &NODE_KEYS[..3]), body };
        if kind.is_box() {
            support::check_box(&node, &mut self.found);
        }
        Ok(Some(Arc::new(node)))
    }

    fn body(&mut self, kind: Kind, content: Option<&str>, depth: usize) -> Result<Body, DocError> {
        if kind.is_text() {
            return Ok(Body::Text(self.inline(content)?));
        }
        if kind.is_leaf() {
            return Ok(Body::Leaf);
        }
        let blocks = self.blocks(Some(kind), content, depth + 1)?;
        let headless = kind.is_item() && blocks.first().is_some_and(|first| first.kind != Kind::Paragraph);
        if headless || (blocks.is_empty() && kind != Kind::Row) {
            self.found.insert(Missing::Structure);
        }
        Ok(Body::Blocks(blocks))
    }

    fn inline(&mut self, content: Option<&str>) -> Result<Inline, DocError> {
        let mut inline = Inline::default();
        for item in list(content)? {
            self.run(&Fields::parse(item.get())?, &mut inline)?;
        }
        Ok(inline)
    }

    fn run(&mut self, fields: &Fields, inline: &mut Inline) -> Result<(), DocError> {
        let marks = self.marks(fields.raw("marks"))?;
        let name = fields.text("type").unwrap_or_default();
        match name.as_str() {
            "text" => {
                let text = fields.text("text").unwrap_or_default();
                if text.contains(OBJECT) {
                    self.found.insert(Missing::Structure);
                }
                inline.push(&text, Piece::Text, marks, others(fields, &["type", "marks", "text"]));
            }
            "hardBreak" => inline.push(BREAK.encode_utf8(&mut [0; 4]), Piece::Break, marks, others(fields, &["type", "marks"])),
            "image" => {
                let picture = Picture { attrs: Fields::parse(fields.raw("attrs").unwrap_or("{}"))? };
                support::check_picture(&picture, &mut self.found);
                inline.push(OBJECT.encode_utf8(&mut [0; 4]), Piece::Image(Arc::new(picture)), marks, others(fields, &["type", "marks", "attrs"]));
            }
            _ => {
                if let Some(kind) = AtomKind::parse(&name) {
                    support::check_atom(kind, &mut self.found);
                    let atom = Atom::new(kind, Fields::parse(fields.raw("attrs").filter(|raw| *raw != "null").unwrap_or("{}"))?);
                    inline.push(OBJECT.encode_utf8(&mut [0; 4]), Piece::Atom(Arc::new(atom)), marks, others(fields, &["type", "marks", "attrs"]));
                    return Ok(());
                }
                self.found.insert(if Kind::parse(&name).is_some() { Missing::Structure } else { support::unknown_node(&name) });
            }
        }
        Ok(())
    }

    fn marks(&mut self, raw: Option<&str>) -> Result<Marks, DocError> {
        let Some(raw) = raw.filter(|raw| *raw != "null") else { return Ok(Marks::default()) };
        if let Some(known) = self.marks.get(raw) {
            return Ok(known.clone());
        }
        let mut marks = Vec::new();
        for item in list(Some(raw))? {
            marks.extend(self.mark(&Fields::parse(item.get())?)?);
        }
        let marks = Marks::from(marks);
        self.marks.insert(raw.into(), marks.clone());
        Ok(marks)
    }

    fn mark(&mut self, fields: &Fields) -> Result<Option<Mark>, DocError> {
        let name = fields.text("type").unwrap_or_default();
        let Some(kind) = MarkKind::parse(&name) else {
            self.found.insert(support::unknown_mark(&name));
            return Ok(None);
        };
        let attrs = self.attrs(None, fields.raw("attrs"))?;
        Ok(Some(Mark { kind, attrs, rest: others(fields, &["type", "attrs"]) }))
    }
}
