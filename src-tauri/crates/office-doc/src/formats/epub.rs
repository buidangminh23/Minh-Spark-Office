use super::frame::Frame;
use super::markup::{Dialect, Markup};
use super::paint::{first_font, hex, in_points};
use super::photos::{mime, Gallery};
use super::story::Story;
use super::web::RULES;
use super::xml::{escaped, HEADER};
use super::Part;
use crate::inline::Piece;
use crate::look::INK;
use crate::node::{Kind, Node};
use chrono::Utc;
use sha2::{Digest, Sha256};
use std::sync::Arc;

const CONTAINER: &str = "<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>";
const CONTENTS: &str = "Mục lục";
const NOTES: &str = "Chú thích";
const CHAPTER: &str = "Chương";
const PAGE: &str = "application/xhtml+xml";
const ID_BYTES: usize = 16;

struct Chapter {
    title: String,
    body: String,
}

fn words(node: &Node) -> String {
    let Some(inline) = node.inline() else { return String::new() };
    inline.ranges().map(|(range, run)| if run.piece == Piece::Text { &inline.text[range] } else { " " }).collect::<String>().trim().to_owned()
}

fn is_opening(node: &Node) -> bool {
    node.kind == Kind::Heading && node.level() == 1
}

fn chapters(story: &Story, markup: &mut Markup) -> Vec<Chapter> {
    let blocks = &story.flat.blocks;
    let mut starts: Vec<usize> = blocks.iter().enumerate().filter(|(_, node)| is_opening(node)).map(|(index, _)| index).collect();
    if starts.first() != Some(&0) {
        starts.insert(0, 0);
    }
    let ends = starts.iter().copied().skip(1).chain([blocks.len()]);
    let spans: Vec<&[Arc<Node>]> = starts.iter().copied().zip(ends).map(|(start, end)| &blocks[start..end]).collect();
    spans.iter().zip(1..).map(|(nodes, number)| {
        let heading = nodes.first().filter(|node| is_opening(node)).map(|node| words(node));
        let title = match heading {
            Some(heading) if !heading.is_empty() => heading,
            Some(_) => format!("{CHAPTER} {number}"),
            None => story.title.to_owned(),
        };
        Chapter { title, body: markup.write(nodes, &Frame::page(&story.sheet)) }
    }).collect()
}

fn page(title: &str, body: &str) -> Vec<u8> {
    format!("{HEADER}<!DOCTYPE html><html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" lang=\"vi\" xml:lang=\"vi\"><head><title>{}</title><link rel=\"stylesheet\" type=\"text/css\" href=\"style.css\"/></head><body>{body}</body></html>", escaped(title)).into_bytes()
}

fn navigation(chapters: &[Chapter], has_notes: bool) -> Vec<u8> {
    let links: String = chapters.iter().zip(1..).map(|(chapter, number)| format!("<li><a href=\"c{number}.xhtml\">{}</a></li>", escaped(&chapter.title))).collect();
    let notes = if has_notes { format!("<li><a href=\"notes.xhtml\">{NOTES}</a></li>") } else { String::new() };
    page(CONTENTS, &format!("<nav epub:type=\"toc\" id=\"toc\"><h1>{CONTENTS}</h1><ol>{links}{notes}</ol></nav>"))
}

fn identifier(story: &Story, chapters: &[Chapter]) -> String {
    let mut digest = Sha256::new();
    digest.update(story.title);
    chapters.iter().for_each(|chapter| digest.update(&chapter.body));
    let id: String = digest.finalize().iter().take(ID_BYTES).map(|byte| format!("{byte:02x}")).collect();
    format!("urn:minhspark:{id}")
}

fn package(story: &Story, chapters: &[Chapter], (pictures, has_notes): (&[Part], bool)) -> Vec<u8> {
    let mathematical = |chapter: &Chapter| if chapter.body.contains("<math ") { " properties=\"mathml\"" } else { "" };
    let mut items: String = chapters.iter().zip(1..).map(|(chapter, number)| format!("<item id=\"c{number}\" href=\"c{number}.xhtml\" media-type=\"{PAGE}\"{}/>", mathematical(chapter))).collect();
    let mut spine: String = (1..=chapters.len()).map(|number| format!("<itemref idref=\"c{number}\"/>")).collect();
    if has_notes {
        items += &format!("<item id=\"notes\" href=\"notes.xhtml\" media-type=\"{PAGE}\"/>");
        spine += "<itemref idref=\"notes\"/>";
    }
    items.extend(pictures.iter().zip(1..).map(|((path, _), number)| format!("<item id=\"i{number}\" href=\"{path}\" media-type=\"{}\"/>", mime(path.rsplit('.').next().unwrap_or_default()))));
    let (title, author, time) = (escaped(story.title), escaped(&story.author()), Utc::now().format("%Y-%m-%dT%H:%M:%SZ"));
    let metadata = format!("<metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:identifier id=\"id\">{}</dc:identifier><dc:title>{title}</dc:title><dc:language>vi</dc:language><dc:creator>{author}</dc:creator><meta property=\"dcterms:modified\">{time}</meta></metadata>", identifier(story, chapters));
    format!("{HEADER}<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"id\">{metadata}<manifest><item id=\"nav\" href=\"nav.xhtml\" media-type=\"{PAGE}\" properties=\"nav\"/><item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>{items}</manifest><spine>{spine}</spine></package>").into_bytes()
}

fn notes_page(notes: &[String]) -> Vec<u8> {
    let lines: String = notes.iter().zip(1..).map(|(note, number)| format!("<aside epub:type=\"footnote\" id=\"n{number}\"><p>{number}. {}</p></aside>", escaped(note))).collect();
    page(NOTES, &format!("<h1>{NOTES}</h1>{lines}"))
}

pub(super) fn book(story: &Story) -> Vec<Part> {
    let mut markup = Markup::new(&story.sheet, Dialect::Book, Some(Gallery::new("images/", "i")));
    let chapters = chapters(story, &mut markup);
    let text = &story.sheet.text;
    let style = format!("body{{font-family:'{}',serif;font-size:{}pt;color:#{}}}{RULES}{}", first_font(&text.family), in_points(text.size), hex(INK), markup.classes());
    let pictures = markup.gallery.take().map(|gallery| gallery.parts).unwrap_or_default();
    let has_notes = !markup.notes.is_empty();
    let inside = |name: &str, bytes: Vec<u8>| (format!("OEBPS/{name}"), bytes);
    let mut parts = vec![("mimetype".to_owned(), b"application/epub+zip".to_vec()), ("META-INF/container.xml".to_owned(), format!("{HEADER}{CONTAINER}").into_bytes())];
    parts.push(inside("content.opf", package(story, &chapters, (&pictures, has_notes))));
    parts.push(inside("nav.xhtml", navigation(&chapters, has_notes)));
    parts.push(inside("style.css", style.into_bytes()));
    parts.extend(chapters.iter().zip(1..).map(|(chapter, number)| inside(&format!("c{number}.xhtml"), page(&chapter.title, &chapter.body))));
    if has_notes {
        parts.push(inside("notes.xhtml", notes_page(&markup.notes)));
    }
    parts.extend(pictures.into_iter().map(|(path, bytes)| inside(&path, bytes)));
    parts
}
