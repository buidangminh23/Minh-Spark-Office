use crate::links::forget_links;
use crate::tree::{crop_box, insert_page, load, normal_rotation, page_at, page_ids, rotation, save, Frame};
use crate::PdfError;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use std::collections::HashSet;

const A4: Frame = Frame { x: 0.0, y: 0.0, width: 595.28, height: 841.89 };
const SMALLEST_PAGE: f32 = 36.0;
const VERSION: &str = "1.7";

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Margins {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl Margins {
    fn sides(self) -> [f32; 4] {
        [self.top, self.right, self.bottom, self.left]
    }

    fn on_paper(self, rotation: i64) -> Self {
        let Self { top, right, bottom, left } = self;
        match rotation {
            90 => Self { left: top, right: bottom, bottom: left, top: right },
            180 => Self { left: right, right: left, top: bottom, bottom: top },
            270 => Self { right: top, left: bottom, top: left, bottom: right },
            _ => self,
        }
    }
}

pub(crate) fn empty_page(size: (f32, f32)) -> Dictionary {
    let frame = Frame { x: 0.0, y: 0.0, width: size.0, height: size.1 };
    dictionary! { "Type" => "Page", "MediaBox" => frame.object(), "CropBox" => frame.object(), "Rotate" => 0, "Resources" => Dictionary::new() }
}

pub(crate) fn blank() -> Result<Vec<u8>, PdfError> {
    let mut document = Document::with_version(VERSION);
    let pages = document.new_object_id();
    let mut page = empty_page((A4.width, A4.height));
    page.set("Parent", pages);
    let page = document.add_object(page);
    document.set_object(pages, dictionary! { "Type" => "Pages", "Kids" => vec![Object::Reference(page)], "Count" => 1 });
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    document.trailer.set("Root", catalog);
    save(document)
}

pub fn rotate(file: &[u8], angle: i64, pages: &[usize]) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let ids = page_ids(&document);
    for index in pages {
        let page = page_at(&ids, *index)?;
        let turned = normal_rotation(rotation(&document, page) + angle);
        document.get_dictionary_mut(page)?.set("Rotate", turned);
    }
    save(document)
}

fn keep(document: &mut Document, ids: &[ObjectId], kept: &[usize]) -> Result<(), PdfError> {
    let staying: Vec<ObjectId> = kept.iter().map(|index| page_at(ids, *index)).collect::<Result<_, _>>()?;
    let dropped: HashSet<ObjectId> = ids.iter().copied().filter(|page| !staying.contains(page)).collect();
    if dropped.is_empty() {
        return Ok(());
    }
    forget_links(document, &staying, &dropped);
    let numbers: Vec<u32> = ids.iter().enumerate().filter(|(_, page)| dropped.contains(page)).map(|(index, _)| index as u32 + 1).collect();
    document.delete_pages(&numbers);
    for page in &dropped {
        document.objects.remove(page);
    }
    document.prune_objects();
    Ok(())
}

pub fn delete(file: &[u8], pages: &[usize]) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let ids = page_ids(&document);
    for index in pages {
        page_at(&ids, *index)?;
    }
    let kept: Vec<usize> = (0..ids.len()).filter(|index| !pages.contains(index)).collect();
    if kept.is_empty() {
        return Err(PdfError::NothingLeft);
    }
    keep(&mut document, &ids, &kept)?;
    save(document)
}

pub fn extract(file: &[u8], pages: &[usize]) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let ids = page_ids(&document);
    keep(&mut document, &ids, pages)?;
    save(document)
}

pub fn crop(file: &[u8], margins: Margins, pages: &[usize]) -> Result<Vec<u8>, PdfError> {
    if margins.sides().iter().any(|side| !side.is_finite() || *side < 0.0) || margins.sides().iter().all(|side| *side == 0.0) {
        return Err(PdfError::NoMargin);
    }
    let mut document = load(file)?;
    let ids = page_ids(&document);
    for index in pages {
        let page = page_at(&ids, *index)?;
        let (seen, cut) = (crop_box(&document, page), margins.on_paper(rotation(&document, page)));
        let left = Frame { x: seen.x + cut.left, y: seen.y + cut.bottom, width: seen.width - cut.left - cut.right, height: seen.height - cut.top - cut.bottom };
        if left.width < SMALLEST_PAGE || left.height < SMALLEST_PAGE {
            return Err(PdfError::MarginTooWide(index + 1));
        }
        document.get_dictionary_mut(page)?.set("CropBox", left.object());
    }
    save(document)
}

pub(crate) fn seen_size(document: &Document, page: ObjectId) -> (f32, f32) {
    crop_box(document, page).seen(rotation(document, page))
}

pub fn insert_blank(file: &[u8], after: usize) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let page = page_at(&page_ids(&document), after)?;
    let empty = empty_page(seen_size(&document, page));
    insert_page(&mut document, page, empty)?;
    save(document)
}

pub fn compress(file: &[u8]) -> Result<Option<Vec<u8>>, PdfError> {
    let mut document = load(file)?;
    document.prune_objects();
    document.compress();
    let smaller = save(document)?;
    Ok((smaller.len() < file.len()).then_some(smaller))
}
