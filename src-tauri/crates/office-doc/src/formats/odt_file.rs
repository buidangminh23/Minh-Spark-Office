use super::frame::Frame;
use super::odt::{spaced, Odt};
use super::odt_styles::{block_shape, block_text, cm, named};
use super::photos::mime;
use super::story::Story;
use super::xml::{escaped, HEADER};
use super::Part;
use crate::inline::Inline;
use crate::look::block_look;
use crate::margins::MarginOf;
use crate::node::{Kind, Node};

const NAMESPACES: &str = "xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" xmlns:style=\"urn:oasis:names:tc:opendocument:xmlns:style:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" xmlns:fo=\"urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" xmlns:svg=\"urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:meta=\"urn:oasis:names:tc:opendocument:xmlns:meta:1.0\" office:version=\"1.3\"";
const FIXED: &str = "<style:style style:name=\"Rule\" style:family=\"paragraph\" style:parent-style-name=\"Standard\"><style:paragraph-properties fo:border-top=\"none\" fo:border-left=\"none\" fo:border-right=\"none\" fo:border-bottom=\"0.75pt solid #808080\" fo:padding=\"0.02cm\"/></style:style><style:style style:name=\"BreakAfter\" style:family=\"paragraph\" style:parent-style-name=\"Standard\"><style:paragraph-properties fo:break-after=\"page\"/></style:style>";
const TYPE: &str = "application/vnd.oasis.opendocument.text";
const XML_PARTS: [&str; 3] = ["content.xml", "styles.xml", "meta.xml"];

fn region(story: &Story, (margin, suffix): (MarginOf, &str), header: bool) -> String {
    let zones = story.lines().patterns(margin, header);
    if zones.iter().all(String::is_empty) && suffix.is_empty() {
        return String::new();
    }
    let format = if story.lines().has_roman_numbers() { "I" } else { "1" };
    let page = format!("<text:page-number text:select-page=\"current\" style:num-format=\"{format}\">1</text:page-number>");
    let words = zones.map(|zone| spaced(&zone).replace("{page}", &page).replace("{roman}", &page).replace("{pages}", "<text:page-count>1</text:page-count>"));
    let name = format!("style:{}{suffix}", if header { "header" } else { "footer" });
    format!("<{name}><text:p text:style-name=\"Region\">{}</text:p></{name}>", words.join("<text:tab/>"))
}

fn regions(story: &Story) -> String {
    let kinds = [(MarginOf::Every, "", true), (MarginOf::Even, "-left", story.has("differentOddEven")), (MarginOf::First, "-first", story.has("differentFirstPage"))];
    let side = |header: bool| kinds.iter().filter(|kind| kind.2).map(|(margin, suffix, _)| region(story, (*margin, suffix), header)).collect::<String>();
    side(true) + &side(false)
}

fn page_layout(story: &Story) -> String {
    let sheet = &story.sheet;
    let turned = if sheet.width > sheet.height { "landscape" } else { "portrait" };
    let line = if sheet.column_line { "<style:column-sep style:width=\"0.02cm\" style:color=\"#808080\" style:height=\"100%\"/>" } else { "" };
    let columns = if sheet.columns > 1 { format!("<style:columns fo:column-count=\"{}\" fo:column-gap=\"{}\">{line}</style:columns>", sheet.columns, cm(sheet.column_gap)) } else { String::new() };
    format!("<style:page-layout style:name=\"PM\"><style:page-layout-properties fo:page-width=\"{}\" fo:page-height=\"{}\" style:print-orientation=\"{turned}\" fo:margin-top=\"{}\" fo:margin-bottom=\"{}\" fo:margin-left=\"{}\" fo:margin-right=\"{}\">{columns}</style:page-layout-properties></style:page-layout>", cm(sheet.width), cm(sheet.height), cm(sheet.top), cm(sheet.bottom), cm(sheet.left), cm(sheet.right))
}

fn named_looks(story: &Story) -> Vec<(String, String)> {
    let frame = Frame::page(&story.sheet);
    let heading = |level: u8| Node::text(Kind::Heading, Inline::default()).with(crate::fields::Fields::from([("level", level.into())]));
    let nodes = std::iter::once(Node::paragraph()).chain((1..=6).map(heading));
    nodes.map(|node| {
        let look = block_look(&node, &story.sheet, &frame.around);
        (block_shape(&look, (0.0, "")), block_text(&look))
    }).collect()
}

fn styles(story: &Story) -> String {
    let width = story.sheet.content_width();
    let region = format!("<style:style style:name=\"Region\" style:family=\"paragraph\" style:parent-style-name=\"Standard\"><style:paragraph-properties fo:margin-bottom=\"0cm\"><style:tab-stops><style:tab-stop style:position=\"{}\" style:type=\"center\"/><style:tab-stop style:position=\"{}\" style:type=\"right\"/></style:tab-stops></style:paragraph-properties><style:text-properties fo:font-size=\"9pt\"/></style:style>", cm(width / 2.0), cm(width));
    let named = named(&story.sheet, &named_looks(story));
    format!("{HEADER}<office:document-styles {NAMESPACES}><office:styles>{named}{region}</office:styles><office:automatic-styles>{}</office:automatic-styles><office:master-styles><style:master-page style:name=\"Standard\" style:page-layout-name=\"PM\">{}</style:master-page></office:master-styles></office:document-styles>", page_layout(story), regions(story))
}

fn manifest(pictures: &[Part]) -> String {
    let entry = |path: &str, kind: &str| format!("<manifest:file-entry manifest:full-path=\"{path}\" manifest:media-type=\"{kind}\"/>");
    let parts: String = XML_PARTS.iter().map(|path| entry(path, "text/xml")).collect();
    let pictures: String = pictures.iter().map(|(path, _)| entry(path, mime(path.rsplit('.').next().unwrap_or_default()))).collect();
    format!("{HEADER}<manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\" manifest:version=\"1.3\">{}{parts}{pictures}</manifest:manifest>", entry("/", TYPE))
}

pub(super) fn odt(story: &Story) -> Vec<Part> {
    let mut writer = Odt::new(&story.sheet);
    let body = writer.write(&story.flat.blocks, &Frame::page(&story.sheet));
    let body = if body.is_empty() { "<text:p text:style-name=\"Standard\"/>".to_owned() } else { body };
    let content = format!("{HEADER}<office:document-content {NAMESPACES}><office:automatic-styles>{}{FIXED}</office:automatic-styles><office:body><office:text>{body}</office:text></office:body></office:document-content>", writer.styles.written());
    let subject = story.property("subject").map(|subject| format!("<dc:subject>{}</dc:subject>", escaped(&subject))).unwrap_or_default();
    let meta = format!("{HEADER}<office:document-meta {NAMESPACES}><office:meta><meta:generator>{}</meta:generator><dc:title>{}</dc:title>{subject}<dc:creator>{}</dc:creator></office:meta></office:document-meta>", super::story::PRODUCT, escaped(story.title), escaped(&story.author()));
    let pictures = writer.gallery.parts;
    let xml = [content, styles(story), meta];
    let mut parts = vec![("mimetype".to_owned(), TYPE.as_bytes().to_vec())];
    parts.extend(XML_PARTS.iter().zip(xml).map(|(path, xml)| ((*path).to_owned(), xml.into_bytes())));
    parts.push(("META-INF/manifest.xml".to_owned(), manifest(&pictures).into_bytes()));
    parts.extend(pictures);
    parts
}
