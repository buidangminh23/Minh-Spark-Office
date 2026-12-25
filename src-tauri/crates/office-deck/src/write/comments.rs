use super::page::Page;
use super::paint::emu;
use crate::dates::iso_text;
use crate::js::{Lookup, Object};
use crate::rels::HEADER;
use crate::xml::{self, escape, escape_attribute, Node};
use serde_json::Value;
use std::collections::BTreeSet;

pub const MODERN: &str = "http://schemas.microsoft.com/office/2018/10/relationships";
pub const AUTHORS: &str = "ppt/authors.xml";
const NAMESPACES: &str = "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p188=\"http://schemas.microsoft.com/office/powerpoint/2018/8/main\"";
const COMMAND: &str = "xmlns:pc=\"http://schemas.microsoft.com/office/powerpoint/2013/main/command\"";
const DRAWING_COMMAND: &str = "xmlns:ac=\"http://schemas.microsoft.com/office/drawing/2013/main/command\"";
const CREATION: &str = "{BB962C8B-B14F-4D97-AF65-F5344CB8AC3E}";
const NO_CREATION: &str = "{00000000-0000-0000-0000-000000000000}";
const MARKERS: [(&str, &str); 5] = [("sp", "spMk"), ("pic", "picMk"), ("graphicFrame", "graphicFrameMk"), ("cxnSp", "cxnSpMk"), ("grpSp", "grpSpMk")];
const GUID_SEEDS: [u32; 4] = [0x9e37_79b1, 0x3c6e_f362, 0xdaa6_6d13, 0x78dd_e6c4];
const CREATION_SEED: u32 = 7;
const GUID_LENGTH: usize = 38;

#[derive(Default)]
pub struct Writers {
    names: Vec<(String, String)>,
    used: BTreeSet<String>,
}

fn hash(value: &str, seed: u32) -> u32 {
    let mut result = value.encode_utf16().fold(0x811c_9dc5 ^ seed, |result, unit| (result ^ u32::from(unit)).wrapping_mul(0x0100_0193));
    result ^= result >> 15;
    result.wrapping_mul(0x2c1b_3c6d)
}

fn guid_of(value: &str) -> String {
    let hex: String = GUID_SEEDS.iter().map(|seed| format!("{:08X}", hash(value, *seed))).collect();
    format!("{{{}-{}-4{}-A{}-{}}}", &hex[..8], &hex[8..12], &hex[13..16], &hex[17..20], &hex[20..])
}

fn is_guid(text: &str) -> bool {
    text.len() == GUID_LENGTH && text.bytes().enumerate().all(|(index, byte)| match index {
        0 => byte == b'{',
        37 => byte == b'}',
        9 | 14 | 19 | 24 => byte == b'-',
        _ => byte.is_ascii_hexdigit(),
    })
}

impl Writers {
    pub fn known(names: Vec<(String, String)>) -> Self {
        Self { names, used: BTreeSet::new() }
    }

    fn guid(&mut self, wanted: &str, seed: &str) -> String {
        let mut guid = if is_guid(wanted) { wanted.to_ascii_uppercase() } else { guid_of(&format!("{seed}:{wanted}")) };
        let mut attempt = 1;
        while !self.used.insert(guid.clone()) {
            guid = guid_of(&format!("{seed}:{wanted}:{attempt}"));
            attempt += 1;
        }
        guid
    }

    fn author(&mut self, name: &str) -> String {
        if let Some((id, _)) = self.names.iter().find(|(_, known)| known == name) {
            return id.clone();
        }
        let id = guid_of(&format!("author:{name}"));
        self.names.push((id.clone(), name.to_owned()));
        id
    }

    pub fn xml(&self) -> Option<String> {
        let authors: String = self.names.iter().map(|(id, name)| {
            let shown = escape_attribute(name);
            format!("<p188:author id=\"{id}\" name=\"{shown}\" initials=\"{}\" userId=\"{shown}\" providerId=\"None\"/>", escape_attribute(&initials(name)))
        }).collect();
        (!authors.is_empty()).then(|| format!("{HEADER}<p188:authorLst {NAMESPACES}>{authors}</p188:authorLst>"))
    }

    fn entry(&mut self, item: &Object, seed: &str) -> String {
        let id = self.guid(item.text("id").unwrap_or_default(), seed);
        let author = self.author(item.text("author").unwrap_or_default());
        let time = item.float("createdAt").unwrap_or(0.0) as i64;
        format!("id=\"{id}\" authorId=\"{author}\" created=\"{}\"", iso_text(time))
    }
}

fn initials(name: &str) -> String {
    let letters: String = name.split_whitespace().filter_map(|word| word.chars().next()).take(4).collect();
    if letters.is_empty() { "?".to_owned() } else { letters.to_uppercase() }
}

fn body(text: &str) -> String {
    let lines: String = text.split('\n').map(|line| match line.trim_end_matches('\r') {
        "" => "<a:p><a:endParaRPr lang=\"vi-VN\"/></a:p>".to_owned(),
        line => format!("<a:p><a:r><a:rPr lang=\"vi-VN\"/><a:t>{}</a:t></a:r></a:p>", escape(line)),
    }).collect();
    format!("<p188:txBody><a:bodyPr/><a:lstStyle/>{lines}</p188:txBody>")
}

fn find_creation(node: &Node) -> Option<&str> {
    node.children.iter().find_map(|item| if item.local() == "creationId" { item.attr("id") } else { find_creation(item) })
}

fn marks(node: &Node, id: &str) -> Option<String> {
    for item in &node.children {
        let marker = MARKERS.iter().find(|(name, _)| *name == item.local()).map(|(_, marker)| marker);
        let properties = marker.and_then(|_| item.children.iter().flat_map(|holder| &holder.children).find(|entry| entry.local() == "cNvPr"));
        let own = marker.zip(properties).map(|(marker, properties)| format!("<ac:{marker} id=\"{}\" creationId=\"{}\"/>", properties.attr("id").unwrap_or_default(), find_creation(properties).unwrap_or(NO_CREATION)));
        if properties.and_then(|properties| properties.attr("id")) == Some(id) {
            return own;
        }
        if let Some(inner) = marks(item, id) {
            return Some(own.unwrap_or_default() + &inner);
        }
    }
    None
}

pub struct Marked {
    pub xml: String,
    pub creation: String,
}

pub fn with_creation(slide: &str, seed: &str) -> Marked {
    let known = slide.split_once("<p14:creationId").and_then(|(_, rest)| rest.split_once("val=\"")).and_then(|(_, rest)| rest.split_once('"')).map(|(id, _)| id.to_owned());
    if let Some(creation) = known.filter(|id| id.parse::<u32>().is_ok()) {
        return Marked { xml: slide.to_owned(), creation };
    }
    let creation = hash(seed, CREATION_SEED).max(1).to_string();
    let extension = format!("<p:ext uri=\"{CREATION}\"><p14:creationId xmlns:p14=\"http://schemas.microsoft.com/office/powerpoint/2010/main\" val=\"{creation}\"/></p:ext>");
    let Some((before, after)) = slide.split_once("</p:cSld>") else { return Marked { xml: slide.to_owned(), creation } };
    let xml = match before.trim_end().strip_suffix("</p:extLst>") {
        Some(open) => format!("{open}{extension}</p:extLst></p:cSld>{after}"),
        None => format!("{before}<p:extLst>{extension}</p:extLst></p:cSld>{after}"),
    };
    Marked { xml, creation }
}

pub fn part_name(slide_id: u32, creation: &str) -> String {
    format!("modernComment_{slide_id:X}_{:X}.xml", creation.parse::<u32>().unwrap_or(0))
}

impl Page<'_> {
    fn comment(&self, comment: &Object, slide: &Node, mark: &str) -> String {
        let element = comment.text("elementId").and_then(|id| self.slide.list("elements").iter().find(|element| element.text("id") == Some(id)));
        let shape = element.and_then(|element| self.marks.get(element.text("id")?));
        let chain = shape.and_then(|shape| marks(slide, &shape.to_string()));
        let own = |axis: &str| comment.part("position").and_then(|position| position.float(axis)).unwrap_or(0.0);
        let base = |axis: &str| element.filter(|_| chain.is_none()).and_then(|element| element.float(axis)).unwrap_or(0.0);
        let [width, height] = self.deck.size();
        let (x, y) = (emu((base("x") + own("x")) / 100.0 * width), emu((base("y") + own("y")) / 100.0 * height));
        let anchor = match chain {
            Some(chain) => format!("<ac:deMkLst {DRAWING_COMMAND}><pc:docMk {COMMAND}/>{}{chain}</ac:deMkLst>", mark.replacen("<pc:sldMk", &format!("<pc:sldMk {COMMAND}"), 1)),
            None => format!("<pc:sldMkLst {COMMAND}><pc:docMk/>{mark}</pc:sldMkLst>"),
        };
        let mut writers = self.deck.writers.borrow_mut();
        let slide_id = self.slide.text("id").unwrap_or_default();
        let head = writers.entry(comment, slide_id);
        let seed = format!("{slide_id}:{}", comment.text("id").unwrap_or_default());
        let replies: String = comment.list("replies").iter().filter_map(Value::as_object).map(|reply| format!("<p188:reply {}>{}</p188:reply>", writers.entry(reply, &seed), body(reply.text("text").unwrap_or_default()))).collect();
        let replies = if replies.is_empty() { replies } else { format!("<p188:replyLst>{replies}</p188:replyLst>") };
        let status = if comment.flag("resolved") { " status=\"resolved\"" } else { "" };
        format!("<p188:cm {head}{status}>{anchor}<p188:pos x=\"{x}\" y=\"{y}\"/>{replies}{}</p188:cm>", body(comment.text("text").unwrap_or_default()))
    }

    pub fn has_comments(&self) -> bool {
        !self.slide.list("comments").is_empty()
    }

    pub fn comments_xml(&self, marked: &Marked, slide_id: u32) -> Option<String> {
        let slide = xml::parse(&marked.xml).ok()?;
        let mark = format!("<pc:sldMk cId=\"{}\" sldId=\"{slide_id}\"/>", marked.creation);
        let comments: String = self.slide.list("comments").iter().filter_map(Value::as_object).map(|comment| self.comment(comment, &slide, &mark)).collect();
        Some(format!("{HEADER}<p188:cmLst {NAMESPACES}>{comments}</p188:cmLst>"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guids_are_kept_or_made_once() {
        let mut writers = Writers::default();
        let own = "{14fc1f3b-aeb5-4182-a9e0-f0794eb13644}";
        assert_eq!(writers.guid(own, "s"), own.to_ascii_uppercase());
        let other = writers.guid(own, "s");
        assert!(is_guid(&other) && other != own.to_ascii_uppercase() && is_guid(&writers.guid("c1", "s")));
        assert_eq!(initials("Nguyễn Văn A"), "NVA");
    }
}
