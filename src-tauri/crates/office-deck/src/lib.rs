mod color;
mod css;
mod dates;
mod error;
mod geometry;
mod guides;
mod js;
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
mod sizes;
mod symbols;
mod theme;
mod transitions;
mod xml;

pub use error::DeckError;

use js::{Fields, Object};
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
