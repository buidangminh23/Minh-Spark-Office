use super::frame::Frame;
use super::markup::{Dialect, Markup};
use super::paint::{first_font, hex, in_points};
use super::photos::{mime, Gallery};
use super::story::{Story, PRODUCT};
use super::xml::escaped;
use super::Part;
use crate::look::INK;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;

const LINE: usize = 76;
const PLACE: &str = "file:///C:/MinhDocs/";
const BOUNDARY: &str = "----=_MinhDocs_";
const PICTURE: &str = "anh-";
pub(super) const RULES: &str = "p,li,td,th{overflow-wrap:anywhere}img{max-width:100%}blockquote{margin:0 0 12px;padding:8px 14px;background:#f5f6f8}pre{white-space:pre-wrap}";

fn metas(story: &Story) -> String {
    let known = [("author", "author"), ("description", "subject"), ("keywords", "keywords")];
    let named = |(name, key): &(&str, &str)| Some(format!("<meta name=\"{name}\" content=\"{}\"/>", escaped(&story.property(key)?)));
    known.iter().filter_map(named).collect::<String>() + &format!("<meta name=\"generator\" content=\"{PRODUCT}\"/>")
}

fn notes(markup: &Markup) -> String {
    if markup.notes.is_empty() {
        return String::new();
    }
    let lines: String = markup.notes.iter().zip(1..).map(|(note, number)| format!("<li id=\"note-{number}\">{} <a href=\"#ref-{number}\">\u{21a9}</a></li>", escaped(note))).collect();
    format!("<div class=\"doc-notes\"><hr/><ol>{lines}</ol></div>")
}

fn body_font(story: &Story) -> String {
    let text = &story.sheet.text;
    format!("font-family:'{}',Arial,sans-serif;font-size:{}pt;color:#{}", first_font(&text.family), in_points(text.size), hex(INK))
}

fn page(story: &Story, gallery: Option<Gallery>) -> (String, Vec<Part>) {
    let mut markup = Markup::new(&story.sheet, Dialect::Web, gallery);
    let body = markup.write(&story.flat.blocks, &Frame::page(&story.sheet));
    let style = format!("body{{{};max-width:820px;margin:40px auto;padding:0 24px;line-height:1.6}}{RULES}.doc-notes{{margin-top:32px;font-size:.9em}}{}", body_font(story), markup.classes());
    let head = format!("<meta charset=\"utf-8\"/><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/><title>{}</title>{}<style>{style}</style>", escaped(story.title), metas(story));
    let page = format!("<!DOCTYPE html>\n<html lang=\"vi\" xmlns=\"http://www.w3.org/1999/xhtml\"><head>{head}</head><body>{body}{}</body></html>", notes(&markup));
    (page, markup.gallery.map(|gallery| gallery.parts).unwrap_or_default())
}

pub(super) fn html(story: &Story) -> String {
    page(story, None).0
}

pub(super) fn folder(story: &Story) -> Vec<Part> {
    let (page, pictures) = page(story, Some(Gallery::new("images/", PICTURE)));
    std::iter::once(("index.html".to_owned(), page.into_bytes())).chain(pictures).collect()
}

pub fn wrapped(bytes: &[u8], line_break: &str) -> String {
    let text = STANDARD.encode(bytes);
    let lines: Vec<&str> = (0..text.len()).step_by(LINE).map(|at| &text[at..text.len().min(at + LINE)]).collect();
    lines.join(line_break)
}

fn letter(name: &str, page: &str, pictures: &[Part]) -> Vec<u8> {
    let whole: String = std::iter::once(page.len()).chain(pictures.iter().map(|picture| picture.1.len())).map(|size| format!("{size:x}")).collect();
    let boundary = format!("{BOUNDARY}{whole}");
    let part = |kind: &str, name: &str, bytes: &[u8]| format!("--{boundary}\r\nContent-Type: {kind}\r\nContent-Transfer-Encoding: base64\r\nContent-Location: {PLACE}{name}\r\n\r\n{}\r\n\r\n", wrapped(bytes, "\r\n"));
    let pictures: String = pictures.iter().map(|(path, bytes)| part(mime(path.rsplit('.').next().unwrap_or_default()), path, bytes)).collect();
    format!("MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary=\"{boundary}\"; type=\"text/html\"\r\n\r\n{}{pictures}--{boundary}--\r\n", part("text/html; charset=\"utf-8\"", name, page.as_bytes())).into_bytes()
}

pub(super) fn single_file(story: &Story) -> Vec<u8> {
    let (page, pictures) = page(story, Some(Gallery::new("", PICTURE)));
    letter("index.html", &page, &pictures)
}

fn section(story: &Story) -> String {
    let sheet = &story.sheet;
    let turned = if sheet.width > sheet.height { "mso-page-orientation:landscape;" } else { "" };
    let edges = [sheet.top, sheet.right, sheet.bottom, sheet.left].map(in_points);
    format!("@page WordSection1{{size:{}pt {}pt;{turned}margin:{}pt {}pt {}pt {}pt;}}div.WordSection1{{page:WordSection1;}}", in_points(sheet.width), in_points(sheet.height), edges[0], edges[1], edges[2], edges[3])
}

pub(super) fn word(story: &Story) -> Vec<u8> {
    let mut markup = Markup::new(&story.sheet, Dialect::Word, Some(Gallery::new("", PICTURE)));
    let body = markup.write(&story.flat.blocks, &Frame::page(&story.sheet));
    let style = format!("{}body{{{}}}{RULES}{}", section(story), body_font(story), markup.classes());
    let view = "<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->";
    let head = format!("<meta http-equiv=\"Content-Type\" content=\"text/html; charset=utf-8\"/><meta name=\"ProgId\" content=\"Word.Document\"/><title>{}</title>{}{view}<style>{style}</style>", escaped(story.title), metas(story));
    let page = format!("<html xmlns:o=\"urn:schemas-microsoft-com:office:office\" xmlns:w=\"urn:schemas-microsoft-com:office:word\" xmlns=\"http://www.w3.org/TR/REC-html40\"><head>{head}</head><body lang=\"VI\"><div class=\"WordSection1\">{body}{}</div></body></html>", notes(&markup));
    letter("tai-lieu.htm", &page, &markup.gallery.map(|gallery| gallery.parts).unwrap_or_default())
}
