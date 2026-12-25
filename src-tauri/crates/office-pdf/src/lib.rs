mod content;
mod document;
mod edit;
mod error;
mod image_page;
mod links;
mod merge;
mod numbers;
mod properties;
mod ranges;
mod render;
mod text;
mod tree;
mod view;

pub use content::PdfComment;
pub use document::{Document, Opened};
pub use edit::{compress, crop, delete, extract, insert_blank, rotate, Margins};
pub use error::PdfError;
pub use image_page::insert_image;
pub use merge::merge;
pub use numbers::{number_pages, NumberFormat, NumberPlace};
pub use properties::Properties;
pub use ranges::{page_ranges, unique_pages, PageRange};
pub use render::{page_texts, paint_page, with_pages, Area, PageSource, Picture, Request, Studio, Turn};
pub use view::{Spot, View};

pub const MM_TO_PT: f32 = 72.0 / 25.4;

pub fn looks_like_pdf(bytes: &[u8]) -> bool {
    const HEAD: usize = 1024;
    const MARK: &[u8] = b"%PDF-";
    bytes[..bytes.len().min(HEAD)].windows(MARK.len()).any(|part| part == MARK)
}

#[cfg(test)]
mod tests;
