use crate::tree::{load, save};
use crate::PdfError;
use lopdf::{decode_text_string, text_string, Dictionary, Document, Object, ObjectId};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Properties {
    pub title: String,
    pub author: String,
    pub subject: String,
    pub keywords: String,
}

fn info(document: &Document) -> Dictionary {
    document.trailer.get_deref(b"Info", document).and_then(Object::as_dict).cloned().unwrap_or_default()
}

fn info_id(document: &Document) -> Option<ObjectId> {
    document.trailer.get(b"Info").and_then(Object::as_reference).ok()
}

impl Properties {
    pub fn read(file: &[u8]) -> Result<Self, PdfError> {
        let document = load(file)?;
        let info = info(&document);
        let text = |key: &[u8]| info.get_deref(key, &document).ok().and_then(|value| decode_text_string(value).ok()).unwrap_or_default();
        Ok(Self { title: text(b"Title"), author: text(b"Author"), subject: text(b"Subject"), keywords: text(b"Keywords") })
    }

    pub fn write(&self, file: &[u8]) -> Result<Vec<u8>, PdfError> {
        let mut document = load(file)?;
        let mut info = info(&document);
        for (key, value) in [("Title", &self.title), ("Author", &self.author), ("Subject", &self.subject), ("Keywords", &self.keywords)] {
            info.set(key, text_string(value.trim()));
        }
        info.set("ModDate", Object::from(chrono::Local::now()));
        match info_id(&document) {
            Some(id) => document.set_object(id, info),
            None => {
                let id = document.add_object(info);
                document.trailer.set("Info", id);
            }
        }
        save(document)
    }
}
