use super::attrs::Attrs;
use super::build::{counted, valued};
use super::links::Links;
use super::media::FOLDER;
use super::order::{ordered, SETTINGS};
use crate::error::WordError;
use crate::names::NAMESPACES;
use crate::package::Builder;
use crate::relations::relations_path;
use crate::time::iso;
use crate::xml::Element;
use std::collections::HashSet;

const TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const WORD_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const CORE_TYPE: &str = "application/vnd.openxmlformats-package.core-properties+xml";
const RELATIONS_TYPE: &str = "application/vnd.openxmlformats-package.relationships+xml";
pub const CORE_LINK: &str = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
pub const EXTENDED_LINK: &str = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";
const IGNORED: &str = "w14 w15";
const COMPAT: &str = "http://schemas.microsoft.com/office/word";
const PICTURES: [(&str, &str); 8] = [
    ("png", "image/png"), ("jpeg", "image/jpeg"), ("jpg", "image/jpeg"), ("gif", "image/gif"), ("bmp", "image/bmp"), ("webp", "image/webp"), ("svg", "image/svg+xml"), ("xml", "application/xml"),
];
const PARTS: [(&str, &str); 10] = [
    ("document", "document.main+xml"), ("styles", "styles+xml"), ("settings", "settings+xml"), ("numbering", "numbering+xml"), ("footnotes", "footnotes+xml"), ("endnotes", "endnotes+xml"), ("comments", "comments+xml"),
    ("commentsExtended", "commentsExtended+xml"), ("header", "header+xml"), ("footer", "footer+xml"),
];

#[derive(Debug, Default)]
pub struct Files {
    pub list: Vec<(String, Element, Option<Links>)>,
    taken: HashSet<String>,
}

impl Files {
    pub fn over(names: &[String]) -> Self {
        Self { list: Vec::new(), taken: names.iter().map(|name| name.to_ascii_lowercase()).collect() }
    }

    pub fn fresh(&mut self, base: &str) -> String {
        let mut at = 1;
        while !self.taken.insert(format!("{FOLDER}{base}{at}.xml")) {
            at += 1;
        }
        format!("{base}{at}")
    }

    pub fn add(&mut self, name: &str, root: Element, links: Option<Links>) {
        self.list.push((name.to_owned(), root, links));
    }
}

pub fn dressed(mut root: Element) -> Element {
    for (prefix, space) in NAMESPACES {
        root.set(&format!("xmlns:{prefix}"), space);
    }
    root
}

pub fn rooted(name: &str) -> Element {
    dressed(Element::new(name)).with("mc:Ignorable", IGNORED)
}

pub fn part_type(name: &str) -> Option<String> {
    let base = name.trim_end_matches(|letter: char| letter.is_ascii_digit());
    PARTS.iter().find(|part| part.0 == base).map(|part| format!("{WORD_TYPE}{}", part.1))
}

pub fn declare(types: &mut Element, path: &str) {
    let part = format!("/{path}");
    let extension = path.rsplit('.').next().unwrap_or_default();
    if types.children("Override").any(|known| known.get("PartName").is_some_and(|known| known.eq_ignore_ascii_case(&part))) {
        return;
    }
    let base = path.rsplit('/').next().and_then(|name| name.strip_suffix(".xml"));
    if let Some(kind) = base.and_then(part_type).or_else(|| (path == "docProps/core.xml").then(|| CORE_TYPE.to_owned())) {
        return types.push(Element::new("Override").with("PartName", part).with("ContentType", kind));
    }
    if types.children("Default").any(|known| known.get("Extension").is_some_and(|known| known.eq_ignore_ascii_case(extension))) {
        return;
    }
    let kind = if extension == "rels" { Some(RELATIONS_TYPE) } else { PICTURES.iter().find(|entry| entry.0 == extension).map(|entry| entry.1) };
    if let Some(kind) = kind {
        let entry = Element::new("Default").with("Extension", extension).with("ContentType", kind);
        types.children.insert(0, crate::xml::Node::Element(entry));
    }
}

pub fn core(page: Attrs<'_>, title: &str, now: i64) -> Element {
    let own = Attrs(page.get("properties"));
    let plain = |name: &str, text: &str| Element::new(name).saying(text);
    let date = |name: &str| Element::new(name).with("xsi:type", "dcterms:W3CDTF").saying(&iso(now));
    let root = Element::new("cp:coreProperties")
        .with("xmlns:cp", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties")
        .with("xmlns:dc", "http://purl.org/dc/elements/1.1/")
        .with("xmlns:dcterms", "http://purl.org/dc/terms/")
        .with("xmlns:dcmitype", "http://purl.org/dc/dcmitype/")
        .with("xmlns:xsi", "http://www.w3.org/2001/XMLSchema-instance");
    let texts = [("dc:title", title), ("dc:subject", own.text("subject")), ("dc:creator", own.shown("author").unwrap_or("Office 23")), ("cp:keywords", own.text("keywords"))];
    root.holding_all(texts.into_iter().filter(|entry| !entry.1.is_empty()).map(|entry| plain(entry.0, entry.1))).holding(date("dcterms:created")).holding(date("dcterms:modified"))
}

pub fn switches(page: Attrs<'_>) -> Vec<(&'static str, bool)> {
    vec![
        ("w:mirrorMargins", page.flag("mirrorMargins")),
        ("w:displayBackgroundShape", page.color("pageColor").is_some()),
        ("w:autoHyphenation", page.flag("hyphenate")),
        ("w:evenAndOddHeaders", page.flag("differentOddEven")),
    ]
}

pub fn separators(kind: &str) -> Element {
    Element::new(&format!("w:{kind}Pr")).holding_all(["-1", "0"].map(|id| Element::new(&format!("w:{kind}")).with("w:id", id)))
}

pub fn settings(page: Attrs<'_>, noted: (bool, bool)) -> Element {
    let on = switches(page).into_iter().filter(|entry| entry.1).map(|entry| Element::new(entry.0));
    let modes = [("compatibilityMode", "15"), ("overrideTableStyleFontSizeAndJustification", "1"), ("enableOpenTypeFeatures", "1"), ("doNotFlipMirrorIndents", "1")];
    let compat = Element::new("w:compat").holding_all(modes.map(|mode| Element::new("w:compatSetting").with("w:name", mode.0).with("w:uri", COMPAT).with("w:val", mode.1)));
    let notes = [noted.0.then(|| separators("footnote")), noted.1.then(|| separators("endnote"))].into_iter().flatten();
    let parts = [counted("w:defaultTabStop", 720), valued("w:characterSpacingControl", "doNotCompress"), compat].into_iter().chain(on).chain(notes);
    let own = ordered("w:settings", parts, SETTINGS);
    let mut root = rooted("w:settings");
    root.children = own.children;
    root
}

pub fn package(files: Files, media: Vec<(String, Vec<u8>)>, core: &Element) -> Result<Vec<u8>, WordError> {
    let mut types = Element::new("Types").with("xmlns", TYPES).holding(Element::new("Default").with("Extension", "rels").with("ContentType", RELATIONS_TYPE));
    let mut root = Links::default();
    root.add("officeDocument", "word/document.xml");
    root.typed(CORE_LINK, "docProps/core.xml");
    declare(&mut types, "docProps/core.xml");
    files.list.iter().for_each(|file| declare(&mut types, &format!("{FOLDER}{}.xml", file.0)));
    media.iter().for_each(|file| declare(&mut types, &format!("{FOLDER}{}", file.0)));
    let mut out = Builder::default();
    out.add("[Content_Types].xml", types.to_document());
    out.add("_rels/.rels", root.to_document());
    out.add("docProps/core.xml", core.to_document());
    place(&mut out, files, media);
    out.finish()
}

pub fn place(out: &mut Builder, files: Files, media: Vec<(String, Vec<u8>)>) {
    for (name, root, links) in files.list {
        let path = format!("{FOLDER}{name}.xml");
        if let Some(links) = links {
            out.add(&relations_path(&path), links.to_document());
        }
        out.add(&path, root.to_document());
    }
    media.into_iter().for_each(|(name, bytes)| out.add(&format!("{FOLDER}{name}"), bytes));
}

pub fn numbering(parts: (Vec<Element>, Vec<Element>)) -> Element {
    rooted("w:numbering").holding_all(parts.0).holding_all(parts.1)
}
