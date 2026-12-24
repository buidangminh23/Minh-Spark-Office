use crate::content::Content;
use crate::{edit, PdfComment, PdfError};
use hayro::hayro_syntax::Pdf;
use std::sync::Arc;

pub enum Opened {
    Ready(Document),
    NeedsFullEditor,
}

pub struct Document {
    content: Content,
    file: Arc<Vec<u8>>,
    pages: Vec<(f32, f32)>,
    revision: u64,
    saved: u64,
}

fn page_sizes(file: &Arc<Vec<u8>>) -> Result<Vec<(f32, f32)>, PdfError> {
    let pdf = Pdf::new(Arc::clone(file)).map_err(|_| PdfError::Unreadable)?;
    let sizes: Vec<_> = pdf.pages().iter().map(|page| page.render_dimensions()).collect();
    if sizes.is_empty() { Err(PdfError::Unreadable) } else { Ok(sizes) }
}

impl Document {
    pub fn blank() -> Result<Self, PdfError> {
        Self::from_file(edit::blank()?)
    }

    pub fn from_file(file: Vec<u8>) -> Result<Self, PdfError> {
        let file = Arc::new(file);
        Ok(Self { content: Content::default(), pages: page_sizes(&file)?, file, revision: 0, saved: 0 })
    }

    pub fn open(bytes: &[u8]) -> Result<Opened, PdfError> {
        let (content, Some(file)) = Content::read(bytes)? else { return Ok(Opened::NeedsFullEditor) };
        let file = Arc::new(file);
        let Ok(pages) = page_sizes(&file) else { return Ok(Opened::NeedsFullEditor) };
        Ok(Opened::Ready(Self { content, file, pages, revision: 0, saved: 0 }))
    }

    pub fn bytes(&self) -> Result<Vec<u8>, PdfError> {
        self.content.write(&self.file, self.pages.len())
    }

    pub fn file(&self) -> Arc<Vec<u8>> {
        Arc::clone(&self.file)
    }

    pub fn pages(&self) -> &[(f32, f32)] {
        &self.pages
    }

    pub fn replace(&mut self, file: Vec<u8>) -> Result<(), PdfError> {
        let file = Arc::new(file);
        self.pages = page_sizes(&file)?;
        self.file = file;
        self.revision += 1;
        Ok(())
    }

    pub fn comments(&self) -> Vec<PdfComment> {
        self.content.comments()
    }

    pub fn add_comment(&mut self, comment: &PdfComment) {
        self.content.add_comment(comment);
        self.revision += 1;
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn is_changed(&self) -> bool {
        self.revision != self.saved
    }

    pub fn mark_saved(&mut self, revision: u64) {
        self.saved = revision;
    }

    pub fn mark_changed(&mut self) {
        self.revision += 1;
    }
}
