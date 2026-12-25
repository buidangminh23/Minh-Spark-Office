#![allow(dead_code)]

use office_word::Notice;
use serde_json::Value;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

pub const SPACES: &str = concat!(
    r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" "#,
    r#"xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" "#,
    r#"xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" "#,
    r#"xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" "#,
    r#"xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml""#
);
const RELATIONS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

#[derive(Default)]
pub struct Docx {
    body: String,
    parts: Vec<(String, Vec<u8>)>,
    relations: Vec<String>,
}

impl Docx {
    pub fn new(body: &str) -> Self {
        Self { body: body.to_owned(), ..Self::default() }
    }

    pub fn part(mut self, kind: &str, root: &str, inside: &str) -> Self {
        let id = format!("rId{kind}");
        self.relations.push(format!(r#"<Relationship Id="{id}" Type="{RELATIONS}/{kind}" Target="{kind}.xml"/>"#));
        self.parts.push((format!("word/{kind}.xml"), format!("<w:{root} {SPACES}>{inside}</w:{root}>").into_bytes()));
        self
    }

    pub fn raw(mut self, path: &str, bytes: &[u8]) -> Self {
        self.parts.push((path.to_owned(), bytes.to_vec()));
        self
    }

    pub fn link(mut self, id: &str, kind: &str, target: &str, external: bool) -> Self {
        let mode = if external { r#" TargetMode="External""# } else { "" };
        self.relations.push(format!(r#"<Relationship Id="{id}" Type="{RELATIONS}/{kind}" Target="{target}"{mode}/>"#));
        self
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut add = |name: &str, bytes: &[u8]| {
            zip.start_file(name, SimpleFileOptions::default()).expect("a part starts");
            zip.write_all(bytes).expect("a part is written");
        };
        add("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>"#);
        add("_rels/.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RELATIONS}/officeDocument" Target="word/document.xml"/></Relationships>"#).as_bytes());
        add("word/document.xml", format!("<w:document {SPACES}><w:body>{}</w:body></w:document>", self.body).as_bytes());
        add("word/_rels/document.xml.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{}</Relationships>"#, self.relations.concat()).as_bytes());
        self.parts.iter().for_each(|(name, bytes)| add(name, bytes));
        zip.finish().expect("the package closes").into_inner()
    }

    pub fn open(&self) -> Opened {
        opened(&self.bytes())
    }
}

pub struct Opened {
    pub content: Value,
    pub notices: Vec<Notice>,
}

impl Opened {
    pub fn blocks(&self) -> &[Value] {
        self.content["json"]["content"].as_array().expect("the document has blocks")
    }

    pub fn page(&self) -> &Value {
        &self.content["page"]
    }
}

pub fn opened(bytes: &[u8]) -> Opened {
    let imported = office_word::read(bytes).expect("the document opens");
    Opened { content: serde_json::from_slice(&imported.content).expect("the content is JSON"), notices: imported.notices }
}

pub fn paragraph(text: &str) -> String {
    format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
}

pub fn styled(properties: &str, run: &str, text: &str) -> String {
    format!(r#"<w:p><w:pPr>{properties}</w:pPr><w:r><w:rPr>{run}</w:rPr><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#)
}

pub fn item(id: u32, level: u32, text: &str) -> String {
    styled(&format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{id}"/></w:numPr>"#), "", text)
}

pub fn text_of(node: &Value) -> String {
    let own = node["text"].as_str().unwrap_or_default().to_owned();
    node["content"].as_array().into_iter().flatten().fold(own, |text, child| text + &text_of(child))
}

pub fn mark<'a>(node: &'a Value, name: &str) -> &'a Value {
    node["marks"].as_array().and_then(|marks| marks.iter().find(|mark| mark["type"] == name)).unwrap_or(&Value::Null)
}
