use crate::tree::{append_pages, inherited, load, page_ids, save};
use crate::PdfError;
use lopdf::Document;

const PORTABLE: [&str; 13] = ["Type", "Pages", "Info", "Lang", "Version", "Metadata", "ViewerPreferences", "PageMode", "PageLayout", "OutputIntents", "StructTreeRoot", "MarkInfo", "Outlines"];
const INHERITED: [&str; 4] = ["MediaBox", "CropBox", "Resources", "Rotate"];

fn check(document: &Document, file: usize) -> Result<(), PdfError> {
    let foreign = document.catalog()?.iter().map(|(name, _)| String::from_utf8_lossy(name).into_owned()).find(|name| !PORTABLE.contains(&name.as_str()));
    foreign.map_or(Ok(()), |name| Err(PdfError::NotPortable { name, file }))
}

fn append(target: &mut Document, mut other: Document) -> Result<(), PdfError> {
    other.renumber_objects_with(target.max_id + 1);
    let pages = page_ids(&other);
    for page in &pages {
        for key in INHERITED {
            if let Some(value) = inherited(&other, *page, key.as_bytes()) {
                other.get_dictionary_mut(*page)?.set(key, value);
            }
        }
    }
    target.max_id = other.max_id;
    target.objects.extend(other.objects);
    append_pages(target, &pages)
}

pub fn merge(file: &[u8], others: &[Vec<u8>]) -> Result<Vec<u8>, PdfError> {
    let mut target = load(file)?;
    for (index, bytes) in others.iter().enumerate() {
        let number = index + 2;
        let other = load(bytes).map_err(|error| PdfError::MergedFile { file: number, locked: error == PdfError::Locked })?;
        check(&other, number)?;
        append(&mut target, other)?;
    }
    target.prune_objects();
    save(target)
}
