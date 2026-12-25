use crate::document::Document;
use crate::flatten::{flatten, Flat, Reading};
use crate::margins::PageLines;
use crate::sheet::Sheet;
use office_paint::Fonts;

pub(super) const PRODUCT: &str = "Office 23";

pub(super) struct Story<'a> {
    pub flat: Flat,
    pub sheet: Sheet,
    pub title: &'a str,
    document: &'a Document,
}

impl<'a> Story<'a> {
    pub fn read(document: &'a Document, fonts: &mut Fonts, (title, reading): (&'a str, Reading)) -> Self {
        Self { flat: flatten(document, fonts, title, reading), sheet: Sheet::read(document.page()), title, document }
    }

    pub fn property(&self, key: &str) -> Option<String> {
        let known = self.document.page().json("properties")?;
        known[key].as_str().map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned)
    }

    pub fn author(&self) -> String {
        self.property("author").unwrap_or_else(|| PRODUCT.to_owned())
    }

    pub fn has(&self, flag: &str) -> bool {
        self.document.page().flag(flag)
    }

    pub fn lines(&self) -> PageLines<'_> {
        PageLines { page: self.document.page(), sheet: &self.sheet, title: self.title, pages: 1 }
    }
}
