use super::attrs::{mark, marks, Attrs};
use super::build::{field, pieces, plain_run, run, valued};
use super::frame::Frame;
use super::run::run_look;
use super::Writer;
use crate::json::kind;
use crate::time::iso;
use crate::xml::Element;
use serde_json::Value;

const AUTHOR: &str = "Office 23";
const LINKS: [&str; 6] = ["http://", "https://", "mailto:", "tel:", "ftp://", "file:"];
const LONGEST_BOOKMARK: usize = 40;

pub fn bookmark_name(name: &str) -> String {
    let clean: String = name.trim_start_matches("bm-").chars().map(|letter| if letter.is_alphanumeric() || letter == '_' { letter } else { '_' }).collect();
    let lead = if clean.starts_with(|letter: char| letter.is_alphabetic() || letter == '_') { "" } else { "_" };
    lead.chars().chain(clean.chars()).take(LONGEST_BOOKMARK).collect()
}

fn href(node: &Value) -> Option<&str> {
    mark(node, "link").and_then(|link| link.shown("href"))
}

fn plain_text(node: &Value) -> Option<&str> {
    (kind(node) == "text").then(|| node["text"].as_str().unwrap_or_default())
}

impl Writer<'_> {
    pub fn revision(&mut self, name: &str, stamp: Attrs<'_>) -> Element {
        self.revisions += 1;
        let date = stamp.given("date").filter(|date| *date > 0.0).map_or(self.now, |date| date as i64);
        Element::new(name).with("w:id", self.revisions.to_string()).with("w:author", stamp.shown("author").unwrap_or(AUTHOR)).with("w:date", iso(date))
    }

    fn hyperlink(&mut self, target: &str) -> Option<Element> {
        if let Some(anchor) = target.strip_prefix('#') {
            return Some(Element::new("w:hyperlink").with("w:anchor", bookmark_name(anchor)).with("w:history", "1"));
        }
        let lower = target.to_ascii_lowercase();
        let known = LINKS.iter().any(|scheme| lower.starts_with(scheme)) || !lower.contains(':');
        known.then(|| Element::new("w:hyperlink").with("r:id", self.links.outside("hyperlink", target)).with("w:history", "1"))
    }

    pub fn inlines(&mut self, nodes: &[Value], frame: &Frame) -> Vec<Element> {
        let mut out = Vec::new();
        let mut rest = nodes;
        while let Some(first) = rest.first() {
            let target = href(first);
            let length = rest.iter().take_while(|node| href(node) == target).count();
            let parts: Vec<Element> = rest[..length].iter().flat_map(|node| self.inline(node, frame)).collect();
            match target.filter(|_| !parts.is_empty()).and_then(|target| self.hyperlink(target)) {
                Some(link) => out.push(link.holding_all(parts)),
                None => out.extend(parts),
            }
            rest = &rest[length..];
        }
        out
    }

    fn inline(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        if Attrs::of(node).flag("hidden") {
            return Vec::new();
        }
        let mut parts = self.raw(node, frame);
        if parts.is_empty() {
            return parts;
        }
        for (name, element) in [("deletion", "w:del"), ("insertion", "w:ins")] {
            if let Some(stamp) = mark(node, name) {
                parts = vec![self.revision(element, stamp).holding_all(parts)];
            }
        }
        let noted: Vec<String> = marks(node).filter(|mark| mark.0 == "comment").filter_map(|mark| self.comments.number_of(mark.1.text("commentId"))).collect();
        for id in noted {
            parts.insert(0, Element::new("w:commentRangeStart").with("w:id", &id));
            parts.push(Element::new("w:commentRangeEnd").with("w:id", &id));
        }
        parts
    }

    fn raw(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let look = run_look(node, frame.head);
        let deleted = mark(node, "deletion").is_some();
        let attrs = Attrs::of(node);
        let said = |text: &str| if text.is_empty() { Vec::new() } else { vec![run(look.clone(), pieces(text, deleted))] };
        match kind(node) {
            "text" => said(plain_text(node).unwrap_or_default()),
            "hardBreak" => vec![run(look, [Element::new("w:br")])],
            "image" => self.image(node, frame).into_iter().collect(),
            "footnote" => vec![self.note(attrs)],
            "equation" => vec![super::formula::inline(attrs)],
            "bookmark" => self.bookmark(&bookmark_name(attrs.text("name"))).into(),
            "smartChip" => said(attrs.text("value")),
            "mergeField" if deleted => said(&format!("«{}»", attrs.text("name"))),
            "mergeField" => field(&format!("MERGEFIELD \"{}\"", attrs.text("name").replace('"', "")), &format!("«{}»", attrs.text("name")), look.as_ref()),
            "docField" => self.doc_field(attrs, look.as_ref()),
            "crossRef" => self.cross_reference(attrs, look.as_ref()),
            "indexEntry" => index_entry(attrs.text("term")),
            "esignField" => self.signature(node, frame),
            _ => said(&self.shown_text(node)),
        }
    }

    fn signature(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let attrs = Attrs::of(node);
        let label = super::labels::signature(attrs);
        if let Some(image) = attrs.shown("image") {
            let picture = serde_json::json!({ "type": "image", "attrs": { "src": image, "alt": label, "width": "30%" } });
            return self.image(&picture, frame).into_iter().collect();
        }
        vec![plain_run(&attrs.shown("value").map_or_else(|| format!("[{label}]"), str::to_owned))]
    }

    pub fn styled_run(&mut self, style: &str, part: Element) -> Element {
        run(Some(Element::new("w:rPr").holding(valued("w:rStyle", self.style_id(style)))), [part])
    }
}

fn index_entry(term: &str) -> Vec<Element> {
    let term = term.replace('"', "").split(':').map(str::trim).collect::<Vec<_>>().join(":");
    let mark = |kind: &str| run(None, [Element::new("w:fldChar").with("w:fldCharType", kind)]);
    let code = Element::new("w:instrText").with("xml:space", "preserve").saying(&format!(" XE \"{term}\" "));
    if term.is_empty() { Vec::new() } else { vec![mark("begin"), run(None, [code]), mark("end")] }
}
