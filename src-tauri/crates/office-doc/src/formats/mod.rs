mod bullets;
mod css;
mod deck;
mod epub;
mod frame;
mod grids;
mod latex;
mod latex_text;
mod lines;
mod markup;
mod odt;
mod odt_file;
mod odt_styles;
mod outline;
mod paint;
mod photos;
mod raster;
mod rtf;
mod rtf_table;
mod slideshow;
mod story;
#[cfg(test)]
mod tests;
mod web;
mod xml;
mod xps;

pub use raster::{encoded, PictureKind};
pub use web::wrapped;
pub use xps::{xps, PagePicture};

use crate::document::Document;
use crate::flatten::Reading;
use office_paint::Fonts;
use story::Story;

pub type FilePart = (String, Vec<u8>);
type Part = FilePart;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileFormat {
    Web,
    SingleWeb,
    WebFolder,
    OldWord,
    OpenDocument,
    RichText,
    Latex,
    Book,
    Deck,
    Slideshow,
    Workbook,
    Tables,
}

#[derive(Debug)]
pub enum Made {
    File(Vec<u8>),
    Package(Vec<FilePart>),
    Tables(Vec<Vec<u8>>),
}

impl FileFormat {
    fn reading(self) -> Reading {
        match self {
            Self::Web | Self::SingleWeb | Self::WebFolder | Self::OldWord | Self::Latex | Self::Book => Reading::FULL,
            Self::OpenDocument | Self::RichText => Reading::RICH,
            Self::Deck | Self::Slideshow => Reading { draws: true, ..Reading::default() },
            Self::Workbook | Self::Tables => Reading::default(),
        }
    }

    pub fn write(self, document: &Document, fonts: &mut Fonts, title: &str) -> Made {
        let story = Story::read(document, fonts, (title, self.reading()));
        match self {
            Self::Web => Made::File(web::html(&story).into_bytes()),
            Self::SingleWeb => Made::File(web::single_file(&story)),
            Self::WebFolder => Made::Package(web::folder(&story)),
            Self::OldWord => Made::File(web::word(&story)),
            Self::OpenDocument => Made::Package(odt_file::odt(&story)),
            Self::RichText => Made::File(rtf::rtf(&story)),
            Self::Latex => latex::latex(&story),
            Self::Book => Made::Package(epub::book(&story)),
            Self::Deck => Made::File(deck::deck(&story)),
            Self::Slideshow => Made::File(slideshow::slideshow(&story).into_bytes()),
            Self::Workbook => Made::Package(grids::workbook(&story)),
            Self::Tables => Made::Tables(grids::csv(&story)),
        }
    }
}
