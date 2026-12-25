mod animations;
mod axes;
mod book;
mod cards;
mod charts;
pub(crate) mod comments;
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
pub(crate) mod sections;
mod series;
mod shapes;
mod skeleton;
mod slide;
mod tables;
mod text;
mod timing;
mod types;

use crate::error::DeckError;
use crate::js::{Lookup, Object};
use crate::package::Package;
use crate::rels::{rels_path, Rels, HEADER};
use crate::xml::escape;
use comments::Slot;
use files::Part;
use page::Page;
use slide::NAMESPACES;

pub(crate) use files::PIXEL;
pub(crate) use page::{Deck, Marks, OFFICE};
pub(crate) use slide::source_number;
pub(crate) use types::Types;

pub(crate) const FIRST_SLIDE_ID: u32 = 256;
const MASTER_ID: u32 = 2_147_483_648;
const NOTES_SIZE: [u32; 2] = [6_858_000, 9_144_000];
pub(crate) const PRESENTATION: &str = "ppt/presentation.xml";

pub(crate) struct Built {
    pub package: Package,
    pub marks: Vec<Marks>,
    pub size: [i64; 2],
}

pub(crate) fn slide_path(index: usize) -> String {
    format!("ppt/slides/slide{}.xml", index + 1)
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

fn put_slide(package: &mut Package, mut page: Page) -> Marks {
    let name = format!("slide{}.xml", page.number());
    page.relate("slideLayout", &format!("../slideLayouts/{}", layouts::part_of(page.slide.text("layout"))));
    let xml = page.xml();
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
    page.marks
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

pub(crate) fn build(deck: &Deck, title: &str) -> Result<Built, DeckError> {
    if deck.slides.is_empty() {
        return Err(DeckError::NoSlides);
    }
    let size = deck.size().map(paint::emu);
    let mut package = Package::default();
    let marks = deck.slides.iter().enumerate().map(|(index, slide)| put_slide(&mut package, Page::new(deck, index, slide))).collect();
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
    put_presentation(&mut package, deck, size);
    put_properties(&mut package, deck, title);
    Ok(Built { package, marks, size })
}

pub(crate) fn package(presentation: &Object, title: &str) -> Result<Package, DeckError> {
    let deck = Deck::new(presentation);
    let Built { mut package, marks, size } = build(&deck, title)?;
    let slots: Vec<Slot> = deck.slides.iter().zip(marks).enumerate().map(|(index, (slide, marks))| Slot {
        slide,
        path: slide_path(index),
        id: FIRST_SLIDE_ID + index as u32,
        marks,
    }).collect();
    comments::put(&mut package, &slots, size)?;
    Types::default().put(&mut package);
    Ok(package)
}
