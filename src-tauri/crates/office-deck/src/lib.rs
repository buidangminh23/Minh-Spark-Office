pub mod color;
mod css;
mod dates;
mod error;
pub mod geometry;
mod guides;
pub mod js;
mod keep;
mod linked;
mod links;
mod motion;
mod named_colors;
mod omml;
mod package;
mod percent;
mod read;
mod rels;
mod shape_names;
mod show_file;
mod sizes;
mod symbols;
mod theme;
mod transitions;
mod write;
pub mod xml;

pub use error::DeckError;
pub use show_file::as_show;

use js::{Fields, Lookup, Object};
use package::Package;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub message: String,
}

#[derive(Debug)]
pub struct Imported {
    pub content: Vec<u8>,
    pub notices: Vec<Notice>,
}

pub fn read(bytes: &[u8], file_name: &str) -> Result<Imported, DeckError> {
    let package = Package::open(bytes)?;
    let (presentation, notices) = read::presentation(&package, file_name)?;
    let mut envelope = Object::new();
    envelope.put("kind", "slide");
    envelope.put("presentation", presentation);
    Ok(Imported { content: serde_json::to_vec(&envelope)?, notices })
}

pub fn write(content: &[u8], title: &str, original: Option<&[u8]>) -> Result<Vec<u8>, DeckError> {
    let envelope: Object = serde_json::from_slice(content)?;
    let presentation = envelope.part("presentation").unwrap_or(&envelope);
    if let Some(kept) = original.and_then(|original| keep::write(presentation, title, original).ok().flatten()) {
        return Ok(kept);
    }
    write::package(presentation, title)?.save()
}
