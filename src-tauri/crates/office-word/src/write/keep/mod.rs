mod align;
mod book;
mod canon;
mod patch;
mod plan;
mod repage;
mod restyle;
mod stitch;
mod tidy;

pub use repage::background;

use super::attrs::Attrs;
use super::notes::Shelf;
use super::numbers::Numbers;
use super::section::content_width;
use super::style::Sheet;
use super::{comments, heading, Files, Media, Writer};
use crate::error::WordError;
use crate::json::content;
use crate::read::trace::{each_paragraph, paragraphs, Segment};
use crate::read::{self, Reading};
use crate::xml::{Element, Node};
use book::Book;
use plan::{Plan, Step, Story};
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};
use stitch::{each_section, Stitch};
use tidy::{close_fields, highest, pair_ranges, without_comments};

const STRICT: &[u8] = b"http://purl.oclc.org/ooxml/";
const FOLDER: &str = "word/";
const COMMENT: &str = "word-";
const CONTENTS: &str = "_Toc";

type Slots = Vec<Option<Element>>;

fn holds(bytes: &[u8], wanted: &[u8]) -> bool {
    bytes.windows(wanted.len()).any(|window| window == wanted)
}

fn is_plain(book: &mut Book<'_>) -> Result<bool, WordError> {
    let folder = book.main.strip_prefix(FOLDER).is_some_and(|name| !name.contains('/'));
    Ok(folder && !holds(&book.main_text()?, STRICT))
}

fn counted(children: &[&Element]) -> Option<usize> {
    let mut found = Vec::new();
    children.iter().all(|child| paragraphs(child, &mut found)).then_some(found.len())
}

fn gone_comments(list: &Value, dirty: &BTreeSet<String>) -> HashSet<String> {
    let own = |item: &Value| item["id"].as_str().and_then(|id| id.strip_prefix(COMMENT)).map(str::to_owned);
    let threads = list.as_array().into_iter().flatten().filter(|item| item["id"].as_str().is_some_and(|id| dirty.contains(id)));
    threads.flat_map(|item| std::iter::once(item).chain(item["replies"].as_array().into_iter().flatten())).filter_map(own).collect()
}

fn attribute<'a>(root: &'a Element, tag: &str, name: &str) -> Vec<&'a str> {
    root.descendants(tag).into_iter().filter_map(|own| own.get(name)).collect()
}

fn taken_ids(root: &Element) -> i64 {
    let mut stack = vec![root];
    let mut found = Vec::new();
    while let Some(element) = stack.pop() {
        found.extend(element.attr("id"));
        stack.extend(element.elements());
    }
    highest(found.into_iter())
}

fn seated<'a>(document: &'a Value, title: &'a str, book: &mut Book<'_>, reading: &Reading) -> Result<Writer<'a>, WordError> {
    let mut writer = Writer::fresh(document, title);
    let last = |root: &Option<(String, Element)>, tag: &str, name: &str| root.as_ref().map_or(0, |root| highest(attribute(&root.1, tag, name).into_iter()));
    let numbering = book.root("numbering")?;
    writer.numbers = Numbers::after(last(&numbering, "abstractNum", "w:abstractNumId"), last(&numbering, "num", "w:numId"));
    writer.feet = Shelf::new("footnote", last(&book.root("footnotes")?, "footnote", "w:id"));
    writer.ends = Shelf::new("endnote", last(&book.root("endnotes")?, "endnote", "w:id"));
    writer.comments = comments::Notes::of(&document["comments"], last(&book.root("comments")?, "comment", "w:id") as usize + 1);
    writer.sheet = book.root("styles")?.map_or_else(|| Sheet::over(&Element::new("w:styles")), |styles| Sheet::over(&styles.1));
    writer.links = book.links()?;
    writer.media = Media::over(book.names());
    writer.files = Files::over(book.names());
    writer.headings = heading::Plan::knowing(&reading.trace.headings);
    writer.drawings = highest(attribute(&reading.root, "docPr", "id").into_iter()) as usize;
    writer.bookmarks = taken_ids(&reading.root) as usize;
    writer.revisions = writer.bookmarks;
    let names = attribute(&reading.root, "bookmarkStart", "w:name");
    writer.outline.start_after(highest(names.into_iter().filter_map(|name| name.strip_prefix(CONTENTS))) as usize);
    Ok(writer)
}

fn slots(body: &mut Element) -> (Slots, Vec<Element>) {
    let mut sections = Vec::new();
    each_section(body, &mut |section| sections.push(section.clone()));
    let elements = std::mem::take(&mut body.children).into_iter().filter_map(|node| match node {
        Node::Element(element) => Some(element),
        Node::Text(_) => None,
    });
    let (last, children): (Vec<Element>, Vec<Element>) = elements.partition(|child| child.is("sectPr"));
    if last.is_empty() {
        sections.push(Element::new("w:sectPr"));
    }
    (children.into_iter().map(Some).collect(), sections)
}

fn section_count(children: impl Iterator<Item = Element>) -> usize {
    let mut count = 0;
    children.for_each(|mut child| {
        let mut holder = Element::new("w:body").holding(std::mem::take(&mut child));
        each_section(&mut holder, &mut |_| count += 1);
    });
    count
}

impl Writer<'_> {
    fn assembled(&mut self, plan: &Plan<'_>, segments: &[Segment], nodes: &[Value], source: (Slots, Vec<Element>)) -> Element {
        let (mut slots, sections) = source;
        let mut stitch = Stitch::over(sections);
        let width = content_width(self.page);
        for step in plan.steps() {
            match step {
                Step::Keep(index) => slots[segments[index].children.clone()].iter_mut().filter_map(Option::take).for_each(|child| stitch.keep(child)),
                Step::Patch(index, at) => {
                    let mut leaves = plan.leaves(index, at).into_iter();
                    for mut child in slots[segments[index].children.clone()].iter_mut().filter_map(Option::take) {
                        each_paragraph(&mut child, &mut |paragraph| {
                            if let Some((old, new)) = leaves.next().filter(|pair| plan.is_stale(&pair.0, &pair.1)) {
                                *paragraph = self.rewritten(paragraph, (&old, &new), width);
                            }
                        });
                        stitch.keep(child);
                    }
                }
                Step::Swap(gone, fresh) => {
                    let children = segments.get(gone.clone()).filter(|gone| !gone.is_empty()).map_or(0..0, |gone| gone[0].children.start..gone[gone.len() - 1].children.end);
                    let count = section_count(slots[children].iter_mut().filter_map(Option::take));
                    let parts = self.parts(&nodes[fresh]);
                    stitch.swap(count, parts, self.page);
                }
            }
        }
        stitch.finish()
    }

    fn cleaned(&mut self, body: &mut Element, gone: &HashSet<String>) {
        without_comments(body, gone);
        self.settle_comments(body);
        pair_ranges(body);
        close_fields(body);
    }
}

fn emptied(root: &mut Element) -> Option<(Slots, Vec<Element>)> {
    root.children.iter_mut().find_map(|node| match node {
        Node::Element(child) if child.is("body") => Some(slots(child)),
        _ => None,
    })
}

fn reseated(mut root: Element, body: Element, pages: (Attrs<'_>, Attrs<'_>)) -> Element {
    let color = repage::background(pages.1);
    let recolored = repage::background(pages.0) != color;
    let gone = |node: &Node| matches!(node, Node::Element(child) if child.is("body") || (recolored && child.is("background")));
    root.children.retain(|node| !gone(node));
    if recolored {
        root.children.splice(0..0, color.map(Node::Element));
    }
    root.push(body);
    root
}

fn saved(mut book: Book<'_>, mut writer: Writer<'_>, parts: (Element, Element, HashSet<String>), old: Attrs<'_>) -> Result<Vec<u8>, WordError> {
    let (root, body, gone) = parts;
    let notes = book.note(&mut writer, &body)?;
    book.comment(&mut writer, &gone)?;
    book.number(&mut writer)?;
    book.set_up(&mut writer, old, notes)?;
    book.style(&mut writer, old)?;
    book.describe(&writer, old)?;
    let root = reseated(root, body, (old, writer.page));
    book.close(writer, root)
}

pub fn updated(document: &Value, title: &str, original: &[u8]) -> Result<Option<Vec<u8>>, WordError> {
    let Ok(mut reading) = read::read(original) else { return Ok(None) };
    let mut book = Book::open(original)?;
    if !is_plain(&mut book)? || reading.trace.segments.is_empty() {
        return Ok(None);
    }
    let old = std::mem::take(&mut reading.content);
    let (page, nodes) = (Attrs(&old["page"]), content(&document["json"]));
    let threads = [&old, document].map(|side| canon::threads(&side["comments"]));
    let stories = (Story { nodes: content(&old["json"]), threads: &threads[0] }, Story { nodes, threads: &threads[1] });
    if stories.0.digests() == stories.1.digests() && threads[0] == threads[1] && repage::same_look(page, Attrs(&document["page"])) {
        return Ok(Some(original.to_vec()));
    }
    if !book.is_typed() {
        return Ok(None);
    }
    let mut writer = seated(document, title, &mut book, &reading)?;
    let Reading { mut root, trace, .. } = reading;
    let Some((slots, sections)) = emptied(&mut root) else { return Ok(None) };
    let children: Vec<&Element> = slots.iter().flatten().collect();
    let counts = trace.segments.iter().map(|segment| counted(&children[segment.children.clone()])).collect();
    let plan = Plan::of(stories, &trace.segments, counts);
    writer.outline.list(plan.contents);
    let first = sections[0].clone();
    let mut body = writer.assembled(&plan, &trace.segments, nodes, (slots, sections));
    writer.repage(page, &first, &mut body);
    let gone = gone_comments(&old["comments"], &plan.dirty);
    writer.cleaned(&mut body, &gone);
    saved(book, writer, (root, body, gone), page).map(Some)
}
