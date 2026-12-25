mod animations;
mod axes;
mod book;
mod cards;
mod charts;
mod comments;
mod effects;
mod emphasis;
mod files;
mod furniture;
mod layouts;
mod lines;
mod media;
mod notes;
mod page;
mod paint;
mod pictures;
mod place;
mod ranges;
mod run;
mod sections;
mod series;
mod shapes;
mod skeleton;
mod slide;
mod tables;
mod text;
mod timing;

use crate::error::DeckError;
use crate::js::{Lookup, Object};
use crate::package::{extension, Package, CONTENT_TYPES};
use crate::rels::{rels_path, Rels, HEADER};
use crate::xml::escape;
use comments::{AUTHORS, MODERN};
use files::Part;
use page::{Deck, Page, OFFICE};
use slide::NAMESPACES;

pub(crate) use files::PIXEL;

const FIRST_SLIDE_ID: u32 = 256;
const MASTER_ID: u32 = 2_147_483_648;
const NOTES_SIZE: [u32; 2] = [6_858_000, 9_144_000];
const PRESENTATION: &str = "ppt/presentation.xml";
const APPLICATION: &str = "application/vnd.openxmlformats-officedocument";
const FAMILIES: [(&str, &str); 15] = [
    ("ppt/slides/", "presentationml.slide+xml"),
    ("ppt/slideLayouts/", "presentationml.slideLayout+xml"),
    ("ppt/slideMasters/", "presentationml.slideMaster+xml"),
    ("ppt/notesSlides/", "presentationml.notesSlide+xml"),
    ("ppt/notesMasters/", "presentationml.notesMaster+xml"),
    ("ppt/theme/", "theme+xml"),
    ("ppt/charts/", "drawingml.chart+xml"),
    ("ppt/presProps.xml", "presentationml.presProps+xml"),
    ("ppt/viewProps.xml", "presentationml.viewProps+xml"),
    ("ppt/tableStyles.xml", "presentationml.tableStyles+xml"),
    ("ppt/presentation.xml", "presentationml.presentation.main+xml"),
    ("docProps/app.xml", "extended-properties+xml"),
    ("docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"),
    ("ppt/comments/", "application/vnd.ms-powerpoint.comments+xml"),
    (AUTHORS, "application/vnd.ms-powerpoint.authors+xml"),
];

fn content_types(package: &Package) -> String {
    let mut defaults = vec![("rels".to_owned(), "application/vnd.openxmlformats-package.relationships+xml".to_owned()), ("xml".to_owned(), "application/xml".to_owned())];
    let mut overrides = String::new();
    for path in package.paths() {
        let kind = extension(path);
        if !defaults.iter().any(|(known, _)| *known == kind) {
            let mime = if kind == "xlsx" { Some(format!("{APPLICATION}.spreadsheetml.sheet")) } else { files::kind_of(&kind).map(str::to_owned) };
            defaults.extend(mime.map(|mime| (kind.clone(), mime)));
        }
        if kind != "xml" {
            continue;
        }
        if let Some((_, name)) = FAMILIES.iter().find(|(family, _)| path.starts_with(family)) {
            let kind = if name.starts_with("application/") { (*name).to_owned() } else { format!("{APPLICATION}.{name}") };
            overrides += &format!("<Override PartName=\"/{path}\" ContentType=\"{kind}\"/>");
        }
    }
    let defaults: String = defaults.iter().map(|(name, kind)| format!("<Default Extension=\"{name}\" ContentType=\"{kind}\"/>")).collect();
    format!("{HEADER}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">{defaults}{overrides}</Types>")
}

fn put_properties(package: &mut Package, deck: &Deck, title: &str) {
    let author = escape(deck.presentation.filled("author").unwrap_or("Office 23"));
    let time = deck.now.to_utc().format("%Y-%m-%dT%H:%M:%SZ");
    package.put("docProps/core.xml", format!("{HEADER}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:dcmitype=\"http://purl.org/dc/dcmitype/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:title>{}</dc:title><dc:creator>{author}</dc:creator><cp:lastModifiedBy>{author}</cp:lastModifiedBy><cp:revision>1</cp:revision><dcterms:created xsi:type=\"dcterms:W3CDTF\">{time}</dcterms:created><dcterms:modified xsi:type=\"dcterms:W3CDTF\">{time}</dcterms:modified></cp:coreProperties>", escape(title)));
    package.put("docProps/app.xml", format!("{HEADER}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Application>Microsoft Office PowerPoint</Application><Slides>{}</Slides></Properties>", deck.slides.len()));
    let mut rels = Rels::default();
    rels.add(&format!("{OFFICE}/officeDocument"), PRESENTATION);
    rels.add("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml");
    rels.add(&format!("{OFFICE}/extended-properties"), "docProps/app.xml");
    package.put("_rels/.rels", rels.xml());
}

fn put_comments(package: &mut Package, page: &mut Page) -> String {
    let xml = page.xml();
    if !page.has_comments() {
        return xml;
    }
    let slide_id = FIRST_SLIDE_ID + page.index as u32;
    let marked = comments::with_creation(&xml, &format!("{slide_id}:{}", page.slide.text("id").unwrap_or_default()));
    if let Some(list) = page.comments_xml(&marked, slide_id) {
        let name = comments::part_name(slide_id, &marked.creation);
        page.rels.add(&format!("{MODERN}/comments"), &format!("../comments/{name}"));
        package.put(format!("ppt/comments/{name}"), list);
    }
    marked.xml
}

fn put_slide(package: &mut Package, mut page: Page) {
    let name = format!("slide{}.xml", page.number());
    page.relate("slideLayout", &format!("../slideLayouts/{}", layouts::part_of(page.slide.text("layout"))));
    let xml = put_comments(package, &mut page);
    if let Some(notes) = page.notes_xml() {
        let notes_name = format!("notesSlide{}.xml", page.number());
        page.relate("notesSlide", &format!("../notesSlides/{notes_name}"));
        let mut rels = Rels::default();
        rels.add(&format!("{OFFICE}/notesMaster"), "../notesMasters/notesMaster1.xml");
        rels.add(&format!("{OFFICE}/slide"), &format!("../slides/{name}"));
        let path = format!("ppt/notesSlides/{notes_name}");
        package.put(rels_path(&path), rels.xml());
        package.put(path, notes);
    }
    let path = format!("ppt/slides/{name}");
    package.put(rels_path(&path), page.rels.xml());
    package.put(path, xml);
}

fn put_presentation(package: &mut Package, deck: &Deck, size: [i64; 2]) {
    let mut rels = Rels::default();
    let mut add = |kind: &str, target: &str| rels.add(&format!("{OFFICE}/{kind}"), target);
    let master = add("slideMaster", "slideMasters/slideMaster1.xml");
    let links: Vec<String> = (1..=deck.slides.len()).map(|number| add("slide", &format!("slides/slide{number}.xml"))).collect();
    let notes = add("notesMaster", "notesMasters/notesMaster1.xml");
    for (kind, target) in [("presProps", "presProps.xml"), ("viewProps", "viewProps.xml"), ("theme", "theme/theme1.xml"), ("tableStyles", "tableStyles.xml")] {
        add(kind, target);
    }
    if let Some(authors) = deck.writers.borrow().xml() {
        package.put(AUTHORS, authors);
        rels.add(&format!("{MODERN}/authors"), "authors.xml");
    }
    let ids: Vec<u32> = (0..links.len() as u32).map(|index| FIRST_SLIDE_ID + index).collect();
    let slides: String = ids.iter().zip(&links).map(|(id, link)| format!("<p:sldId id=\"{id}\" r:id=\"{link}\"/>")).collect();
    let shows = sections::custom_shows(deck, &links);
    let extensions = sections::extension(&sections::plan(deck), &ids);
    let extensions = if extensions.is_empty() { extensions } else { format!("<p:extLst>{extensions}</p:extLst>") };
    let [cx, cy] = size;
    let [notes_cx, notes_cy] = NOTES_SIZE;
    let xml = format!(
        "{HEADER}<p:presentation {NAMESPACES} saveSubsetFonts=\"1\" autoCompressPictures=\"0\"><p:sldMasterIdLst><p:sldMasterId id=\"{MASTER_ID}\" r:id=\"{master}\"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id=\"{notes}\"/></p:notesMasterIdLst><p:sldIdLst>{slides}</p:sldIdLst><p:sldSz cx=\"{cx}\" cy=\"{cy}\"/><p:notesSz cx=\"{notes_cx}\" cy=\"{notes_cy}\"/>{shows}<p:defaultTextStyle><a:defPPr><a:defRPr lang=\"vi-VN\"/></a:defPPr>{}</p:defaultTextStyle>{extensions}</p:presentation>",
        skeleton::plain_levels(1800)
    );
    package.put(PRESENTATION, xml);
    package.put(rels_path(PRESENTATION), rels.xml());
}

pub fn package(presentation: &Object, title: &str) -> Result<Package, DeckError> {
    let deck = Deck::new(presentation);
    if deck.slides.is_empty() {
        return Err(DeckError::NoSlides);
    }
    let size = deck.size().map(paint::emu);
    let mut package = Package::default();
    for (index, slide) in deck.slides.iter().enumerate() {
        put_slide(&mut package, Page::new(&deck, index, slide));
    }
    let files = deck.files.take();
    for Part { path, data } in files.parts {
        package.put(path, data);
    }
    for (path, columns) in files.books {
        package.put(path, book::workbook(&columns)?);
    }
    skeleton::master(&mut package, size);
    skeleton::notes_master(&mut package);
    skeleton::settings(&mut package);
    package.put("ppt/theme/theme1.xml", skeleton::theme("Office Theme"));
    package.put("ppt/theme/theme2.xml", skeleton::theme("Office Theme"));
    put_presentation(&mut package, &deck, size);
    put_properties(&mut package, &deck, title);
    package.put(CONTENT_TYPES, content_types(&package));
    Ok(package)
}
