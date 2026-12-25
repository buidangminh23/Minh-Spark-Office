mod error;
mod json;
mod math;
mod names;
mod notice;
mod numbers;
mod package;
mod paper;
mod raster;
mod read;
mod relations;
mod svg;
mod symbols;
mod time;
mod units;
mod write;
mod xml;

pub use error::WordError;
pub use notice::Notice;

#[derive(Clone, Debug)]
pub struct Imported {
    pub content: Vec<u8>,
    pub notices: Vec<Notice>,
}

pub fn read(bytes: &[u8]) -> Result<Imported, WordError> {
    let found = read::read(bytes)?;
    Ok(Imported { content: serde_json::to_vec(&found.content)?, notices: found.notices.into_iter().collect() })
}

pub fn write(content: &[u8], title: &str, original: Option<&[u8]>) -> Result<Vec<u8>, WordError> {
    write::write(content, title, original)
}
