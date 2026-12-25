use crate::PdfError;
use lopdf::{Dictionary, Document, Object, ObjectId};

const DEEPEST: usize = 64;
const QUARTER: i64 = 90;
const FULL_TURN: i64 = 360;
const LETTER: Frame = Frame { x: 0.0, y: 0.0, width: 612.0, height: 792.0 };

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Frame {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Frame {
    pub fn object(self) -> Object {
        Object::Array([self.x, self.y, self.x + self.width, self.y + self.height].map(Object::from).to_vec())
    }

    pub fn seen(self, rotation: i64) -> (f32, f32) {
        if rotation % (2 * QUARTER) == 0 { (self.width, self.height) } else { (self.height, self.width) }
    }

    fn common(self, other: Self) -> Option<Self> {
        let (x, y) = (self.x.max(other.x), self.y.max(other.y));
        let (width, height) = ((self.x + self.width).min(other.x + other.width) - x, (self.y + self.height).min(other.y + other.height) - y);
        (width > 0.0 && height > 0.0).then_some(Self { x, y, width, height })
    }
}

pub(crate) fn load(bytes: &[u8]) -> Result<Document, PdfError> {
    let document = Document::load_mem(bytes).map_err(|error| if matches!(error, lopdf::Error::Decryption(_)) { PdfError::Locked } else { PdfError::Unreadable })?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err(PdfError::Locked);
    }
    if document.page_iter().next().is_none() {
        return Err(PdfError::Unreadable);
    }
    Ok(document)
}

pub(crate) fn save(mut document: Document) -> Result<Vec<u8>, PdfError> {
    let mut bytes = Vec::new();
    document.save_modern(&mut bytes)?;
    Ok(bytes)
}

pub(crate) fn page_ids(document: &Document) -> Vec<ObjectId> {
    document.page_iter().collect()
}

pub(crate) fn page_at(pages: &[ObjectId], index: usize) -> Result<ObjectId, PdfError> {
    pages.get(index).copied().ok_or(PdfError::NoSuchPage(index + 1))
}

pub(crate) fn inherited(document: &Document, page: ObjectId, key: &[u8]) -> Option<Object> {
    let mut node = document.get_dictionary(page).ok()?;
    for _ in 0..DEEPEST {
        if let Ok(value) = node.get_deref(key, document) {
            return Some(value.clone());
        }
        node = document.get_dictionary(node.get(b"Parent").ok()?.as_reference().ok()?).ok()?;
    }
    None
}

fn frame(document: &Document, page: ObjectId, key: &[u8]) -> Option<Frame> {
    let Some(Object::Array(corners)) = inherited(document, page, key) else { return None };
    let numbers: Vec<f32> = corners.iter().filter_map(|corner| document.dereference(corner).ok()?.1.as_float().ok()).collect();
    let [left, bottom, right, top] = numbers[..] else { return None };
    let (x, y) = (left.min(right), bottom.min(top));
    let found = Frame { x, y, width: (right - left).abs(), height: (top - bottom).abs() };
    (found.width > 0.0 && found.height > 0.0).then_some(found)
}

pub(crate) fn crop_box(document: &Document, page: ObjectId) -> Frame {
    let media = frame(document, page, b"MediaBox").unwrap_or(LETTER);
    frame(document, page, b"CropBox").and_then(|crop| crop.common(media)).unwrap_or(media)
}

pub(crate) fn rotation(document: &Document, page: ObjectId) -> i64 {
    let turned = inherited(document, page, b"Rotate").and_then(|angle| angle.as_float().ok()).unwrap_or_default();
    normal_rotation(turned.round() as i64)
}

pub(crate) fn normal_rotation(angle: i64) -> i64 {
    ((angle as f64 / QUARTER as f64).round() as i64 * QUARTER).rem_euclid(FULL_TURN)
}

pub(crate) fn root(document: &Document) -> Result<ObjectId, PdfError> {
    Ok(document.catalog()?.get(b"Pages")?.as_reference()?)
}

fn count_up(document: &mut Document, mut node: ObjectId, added: i64) -> Result<(), PdfError> {
    for _ in 0..DEEPEST {
        let dictionary = document.get_dictionary_mut(node)?;
        let count = dictionary.get(b"Count").and_then(Object::as_i64).unwrap_or_default();
        dictionary.set("Count", count + added);
        let Ok(parent) = dictionary.get(b"Parent").and_then(Object::as_reference) else { return Ok(()) };
        node = parent;
    }
    Err(PdfError::Unreadable)
}

fn kids(document: &mut Document, node: ObjectId) -> Result<&mut Vec<Object>, PdfError> {
    let shared = document.get_dictionary(node)?.get(b"Kids")?.as_reference().ok();
    match shared {
        Some(list) => Ok(document.get_object_mut(list)?.as_array_mut()?),
        None => Ok(document.get_dictionary_mut(node)?.get_mut(b"Kids")?.as_array_mut()?),
    }
}

pub(crate) fn append_pages(document: &mut Document, pages: &[ObjectId]) -> Result<(), PdfError> {
    let root = root(document)?;
    for page in pages {
        document.get_dictionary_mut(*page)?.set("Parent", root);
    }
    kids(document, root)?.extend(pages.iter().copied().map(Object::Reference));
    count_up(document, root, pages.len() as i64)
}

pub(crate) fn insert_page(document: &mut Document, after: ObjectId, mut page: Dictionary) -> Result<ObjectId, PdfError> {
    let parent = document.get_dictionary(after)?.get(b"Parent")?.as_reference()?;
    page.set("Parent", parent);
    let added = document.add_object(page);
    let siblings = kids(document, parent)?;
    let place = siblings.iter().position(|kid| kid.as_reference().ok() == Some(after)).map_or(siblings.len(), |place| place + 1);
    siblings.insert(place, Object::Reference(added));
    count_up(document, parent, 1)?;
    Ok(added)
}

pub(crate) fn own_resource(document: &mut Document, page: ObjectId, kind: &str, stem: &str, target: ObjectId) -> Result<String, PdfError> {
    let mut resources = inherited(document, page, b"Resources").and_then(|found| found.as_dict().ok().cloned()).unwrap_or_default();
    let mut named = resources.get_deref(kind.as_bytes(), document).and_then(Object::as_dict).cloned().unwrap_or_default();
    let name = (0..).map(|number| format!("{stem}{number}")).find(|name| !named.has(name.as_bytes())).ok_or(PdfError::Unreadable)?;
    named.set(name.as_str(), target);
    resources.set(kind, named);
    document.get_dictionary_mut(page)?.set("Resources", resources);
    Ok(name)
}

pub(crate) fn draw_over(document: &mut Document, page: ObjectId, drawing: String) -> Result<(), PdfError> {
    let before = document.add_object(lopdf::Stream::new(Dictionary::new(), b"q\n".to_vec()));
    let after = document.add_object(lopdf::Stream::new(Dictionary::new(), format!("\nQ\n{drawing}").into_bytes()));
    let drawn = document.get_page_contents(page).into_iter();
    let contents = std::iter::once(before).chain(drawn).chain(std::iter::once(after)).map(Object::Reference).collect();
    document.get_dictionary_mut(page)?.set("Contents", Object::Array(contents));
    Ok(())
}
