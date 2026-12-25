use lopdf::{Document, Object, ObjectId};
use std::collections::HashSet;

const PAGE_BOUND: [&str; 3] = ["StructTreeRoot", "MarkInfo", "Outlines"];

fn destination<'a>(document: &'a Document, link: &'a Object) -> Option<ObjectId> {
    let link = document.dereference(link).ok()?.1.as_dict().ok()?;
    let direct = link.get_deref(b"Dest", document).ok();
    let jump = || link.get_deref(b"A", document).ok()?.as_dict().ok()?.get_deref(b"D", document).ok();
    direct.or_else(jump)?.as_array().ok()?.first()?.as_reference().ok()
}

pub(crate) fn forget_links(document: &mut Document, kept: &[ObjectId], dropped: &HashSet<ObjectId>) {
    for page in kept {
        let Some(Object::Array(annotations)) = crate::tree::inherited(document, *page, b"Annots") else { continue };
        let left: Vec<Object> = annotations.iter().filter(|link| destination(document, link).is_none_or(|target| !dropped.contains(&target))).cloned().collect();
        if left.len() < annotations.len() {
            if let Ok(page) = document.get_dictionary_mut(*page) {
                page.set("Annots", left);
            }
        }
    }
    if let Ok(catalog) = document.catalog_mut() {
        for key in PAGE_BOUND {
            catalog.remove(key.as_bytes());
        }
    }
}
