use crate::document::{Document, Focus, Grouping};
use crate::error::SlideError;
use crate::fields::Fields;
use std::sync::Arc;

const HEADER_FOOTER: &str = "headerFooter";
const MASTER: &str = "slideMaster";
const NOTES_ONLY: [&str; 2] = ["notesHeader", "notesFooter"];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HeaderFooter {
    pub shows_date: bool,
    pub is_fixed: bool,
    pub date_format: String,
    pub fixed_date: String,
    pub shows_number: bool,
    pub shows_footer: bool,
    pub footer: String,
    pub skips_title: bool,
    pub notes_header: String,
    pub notes_footer: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Master {
    pub is_on: bool,
    pub header: String,
    pub footer: String,
    pub logo: String,
    pub shows_number: bool,
}

fn worded(fields: &Fields, key: &str) -> String {
    fields.text(key).unwrap_or_default()
}

impl HeaderFooter {
    fn of(fields: &Fields) -> Self {
        Self {
            shows_date: fields.flag("showDate"),
            is_fixed: fields.text("dateMode").as_deref() == Some("fixed"),
            date_format: fields.text("dateFormat").unwrap_or_else(|| crate::dates::DEFAULT_DATE.to_owned()),
            fixed_date: worded(fields, "fixedDate"),
            shows_number: fields.flag("showSlideNumber"),
            shows_footer: fields.flag("showFooter"),
            footer: worded(fields, "footerText"),
            skips_title: fields.flag("hideOnTitle"),
            notes_header: worded(fields, "notesHeader"),
            notes_footer: worded(fields, "notesFooter"),
        }
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        let flags = [("showDate", self.shows_date), ("showSlideNumber", self.shows_number), ("showFooter", self.shows_footer), ("hideOnTitle", self.skips_title)];
        for (key, value) in flags {
            fields.set(key, &value)?;
        }
        fields.set("dateMode", if self.is_fixed { "fixed" } else { "auto" })?;
        let words = [("dateFormat", &self.date_format), ("fixedDate", &self.fixed_date), ("footerText", &self.footer), ("notesHeader", &self.notes_header), ("notesFooter", &self.notes_footer)];
        for (key, value) in words {
            fields.set(key, value)?;
        }
        Ok(())
    }
}

impl Document {
    fn own_header_footer(&self, slide: usize) -> Option<Fields> {
        self.slides.get(slide).and_then(|slide| slide.fields.get(HEADER_FOOTER)).or_else(|| self.deck.get(HEADER_FOOTER))
    }

    pub fn header_footer(&self, slide: usize) -> HeaderFooter {
        if let Some(own) = self.own_header_footer(slide) {
            return HeaderFooter::of(&own);
        }
        let master = Some(self.master()).filter(|master| master.is_on).unwrap_or_default();
        HeaderFooter { shows_number: master.shows_number, shows_footer: !master.footer.is_empty(), footer: master.footer, ..HeaderFooter::of(&Fields::default()) }
    }

    pub fn set_header_footer(&mut self, slide: usize, wanted: &HeaderFooter, everywhere: bool) -> Result<(), SlideError> {
        let (mut deck, mut slides) = (self.deck.clone(), self.slides.clone());
        let mut fields = self.own_header_footer(slide).unwrap_or_default();
        wanted.write(&mut fields)?;
        if everywhere {
            deck.set(HEADER_FOOTER, &fields)?;
            for slide in slides.iter_mut().filter(|slide| slide.fields.raw(HEADER_FOOTER).is_some()) {
                Arc::make_mut(slide).fields.remove(HEADER_FOOTER);
            }
        } else {
            let mut shared = deck.get::<Fields>(HEADER_FOOTER).unwrap_or_default();
            for (key, value) in NOTES_ONLY.into_iter().zip([&wanted.notes_header, &wanted.notes_footer]) {
                shared.set(key, value)?;
            }
            if deck.raw(HEADER_FOOTER).is_some() || !wanted.notes_header.is_empty() || !wanted.notes_footer.is_empty() {
                deck.set(HEADER_FOOTER, &shared)?;
            }
            Arc::make_mut(&mut slides[slide]).fields.set(HEADER_FOOTER, &fields)?;
        }
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn master(&self) -> Master {
        let fields = self.deck.get::<Fields>(MASTER).unwrap_or_default();
        Master { is_on: fields.flag("enabled"), header: worded(&fields, "headerText"), footer: worded(&fields, "footerText"), logo: worded(&fields, "logoUrl"), shows_number: fields.flag("showSlideNumber") }
    }

    pub fn set_master(&mut self, master: &Master) -> Result<(), SlideError> {
        self.edit_deck(|deck| {
            let mut fields = deck.get::<Fields>(MASTER).unwrap_or_default();
            fields.set("enabled", &master.is_on)?;
            fields.set("headerText", &master.header)?;
            fields.set("footerText", &master.footer)?;
            fields.set("logoUrl", &master.logo)?;
            fields.set("showSlideNumber", &master.shows_number)?;
            deck.set(MASTER, &fields)
        })
    }
}
