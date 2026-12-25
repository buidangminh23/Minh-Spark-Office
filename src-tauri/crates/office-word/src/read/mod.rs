mod areas;
mod art;
mod blocks;
mod color;
mod comments;
mod contents;
mod context;
mod fields;
mod inline;
mod levels;
mod lists;
mod look;
mod model;
mod numbering;
mod page;
mod para;
mod picture;
mod regions;
mod section;
mod shapes;
mod styles;
mod table;
mod theme;
pub mod trace;
mod vml;
mod watermark;

pub use look::HIGHLIGHTS;
pub use watermark::{IMAGE_ID, TEXT_ID};

use crate::error::WordError;
use crate::json::Attrs;
use crate::package::Package;
use crate::relations::{main_part, Relations};
use crate::xml::Element;
use crate::Notice;
use comments::Comments;
use context::{Context, Notes, Room};
use numbering::Numbering;
use section::Pages;
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use styles::Styles;
use theme::Theme;
use trace::Trace;

const KEPT_OUT: [&str; 3] = ["_Toc", "_Ref", "_GoBack"];

pub struct Reading {
    pub content: Value,
    pub notices: BTreeSet<Notice>,
    pub root: Element,
    pub trace: Trace,
}

struct Source<'a> {
    package: Package<'a>,
    relations: Relations,
}

impl Source<'_> {
    fn part(&mut self, kind: &str, fallback: &str) -> Result<Option<Element>, WordError> {
        let path = self.relations.path_of_kind(kind).filter(|path| self.package.actual_name(path).is_some());
        self.package.xml(path.as_deref().unwrap_or(fallback))
    }
}

fn notes(root: Option<Element>, name: &str) -> HashMap<String, String> {
    let kept = |note: &&Element| note.attr("id") != Some("-1") && matches!(note.attr("type"), None | Some("normal"));
    let text = |note: &Element| note.descendants("p").into_iter().map(regions::plain_text).filter(|text| !text.is_empty()).collect::<Vec<_>>().join(" ");
    root.iter().flat_map(|root| root.children(name)).filter(kept).map(|note| (note.attr("id").unwrap_or_default().to_owned(), text(note))).collect()
}

fn bookmarks(root: &Element) -> HashSet<String> {
    let anchors = root.descendants("hyperlink").into_iter().filter_map(|link| link.attr("anchor")).map(str::to_owned);
    let mut wanted: HashSet<String> = anchors.collect();
    for text in root.descendants("instrText") {
        let words = fields::words(&text.text());
        wanted.extend(words.iter().position(|word| word == "\\l").and_then(|at| words.get(at + 1)).cloned());
    }
    let kept = |name: &&str| !name.is_empty() && (!name.starts_with('_') || (wanted.contains(*name) && !KEPT_OUT.iter().any(|prefix| name.starts_with(prefix))));
    root.descendants("bookmarkStart").into_iter().filter_map(|mark| mark.attr("name")).filter(kept).map(str::to_owned).collect()
}

fn sections<'a>(element: &'a Element, out: &mut Vec<&'a Element>) {
    for child in element.elements() {
        match child.local() {
            "sectPr" => out.push(child),
            "sectPrChange" => {}
            _ => sections(child, out),
        }
    }
}

fn section_kind(section: &&Element) -> String {
    section.child_attr("type", "val").unwrap_or("nextPage").to_owned()
}

fn page(source: &mut Source<'_>, sections: &[&Element], styles: &Styles) -> Result<Attrs, WordError> {
    let mut page = Map::new();
    section::standard(&mut page);
    page::style_settings(styles, &mut page);
    page::document_settings(source.part("settings", "word/settings.xml")?.as_ref(), &mut page);
    page::properties(source.package.xml("docProps/core.xml")?.as_ref(), &mut page);
    if let Some(section) = sections.first() {
        section::layout(section, &mut page);
        Pages { package: &mut source.package, relations: &source.relations, styles }.headers(sections, &mut page)?;
    }
    Ok(page)
}

fn remarks(source: &mut Source<'_>) -> Result<(Notes, Comments), WordError> {
    let foot = notes(source.part("footnotes", "word/footnotes.xml")?, "footnote");
    let end = notes(source.part("endnotes", "word/endnotes.xml")?, "endnote");
    let comments = Comments::read(source.part("comments", "word/comments.xml")?, source.part("commentsExtended", "word/commentsExtended.xml")?);
    Ok((Notes { foot, end }, comments))
}

fn decor(source: &mut Source<'_>) -> Result<(Styles, Numbering), WordError> {
    let theme = source.part("theme", "word/theme/theme1.xml")?.map(|theme| Theme::read(&theme)).unwrap_or_default();
    let styles = Styles::read(source.part("styles", "word/styles.xml")?, theme);
    Ok((styles, Numbering::read(source.part("numbering", "word/numbering.xml")?)))
}

pub fn read(bytes: &[u8]) -> Result<Reading, WordError> {
    let mut package = Package::open(bytes)?;
    let main = main_part(&mut package)?;
    let root = package.xml(&main)?.ok_or(WordError::NotWord)?;
    let body = root.child("body").ok_or(WordError::NotWord)?;
    let relations = Relations::of(&mut package, &main)?;
    let mut source = Source { package, relations };
    let (styles, numbering) = decor(&mut source)?;
    let mut found = Vec::new();
    sections(body, &mut found);
    let page = page(&mut source, &found, &styles)?;
    let (notes, comments) = remarks(&mut source)?;
    let (content_width, margin_left) = section::room(found.first().copied());
    let section_kinds = found.iter().map(section_kind).collect();
    let mut context = Context {
        package: source.package,
        styles,
        numbering,
        relations: source.relations,
        bookmarks: bookmarks(&root),
        notes,
        comments,
        room: Room { content_width, margin_left },
        jumps: Vec::new(), boxes: Vec::new(),
        section_kinds,
        sections: 0, depth: 0,
        notices: BTreeSet::new(), trace: Trace::default(),
    };
    let content = finished(&root, body, page, &mut context);
    let Context { notices, trace, .. } = context;
    Ok(Reading { content, notices, root, trace })
}

fn finished(root: &Element, body: &Element, mut page: Attrs, context: &mut Context<'_>) -> Value {
    context.page_color(root, &mut page);
    let content = context.traced(body);
    let mut out = json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": page });
    let comments = context.comments.to_json();
    if !comments.is_empty() {
        out["comments"] = Value::Array(comments);
    }
    out
}
