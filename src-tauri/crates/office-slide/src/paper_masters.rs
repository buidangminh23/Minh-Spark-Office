use crate::document::Document;
use crate::error::SlideError;
use crate::fields::Fields;

const HANDOUT: &str = "handoutMaster";
const NOTES: &str = "notesMaster";
const LANDSCAPE: &str = "landscape";
const PORTRAIT: &str = "portrait";
const USUAL_PER_PAGE: u32 = 3;
const USUAL_NOTES_SIZE: u32 = 12;
const NOTES_SIZES: (f64, f64) = (8.0, 28.0);

pub const PER_PAGE: [u32; 6] = [1, 2, 3, 4, 6, 9];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandoutMaster {
    pub per_page: u32,
    pub is_landscape: bool,
    pub header: String,
    pub footer: String,
    pub shows_date: bool,
    pub shows_number: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotesMaster {
    pub is_landscape: bool,
    pub header: String,
    pub footer: String,
    pub shows_slide: bool,
    pub shows_number: bool,
    pub size: u32,
}

fn direction(is_landscape: bool) -> &'static str {
    if is_landscape { LANDSCAPE } else { PORTRAIT }
}

fn is_landscape(fields: &Fields) -> bool {
    fields.text("orientation").as_deref() == Some(LANDSCAPE)
}

fn is_shown(fields: &Fields, key: &str) -> bool {
    fields.get(key).unwrap_or(true)
}

pub fn notes_size(typed: &str) -> u32 {
    typed.trim().parse::<f64>().ok().filter(|size| size.is_finite()).map_or(USUAL_NOTES_SIZE, |size| size.round().clamp(NOTES_SIZES.0, NOTES_SIZES.1) as u32)
}

impl HandoutMaster {
    fn of(fields: &Fields) -> Self {
        Self {
            per_page: fields.get("slidesPerPage").filter(|count| PER_PAGE.contains(count)).unwrap_or(USUAL_PER_PAGE),
            is_landscape: is_landscape(fields),
            header: fields.text("header").unwrap_or_default(),
            footer: fields.text("footer").unwrap_or_default(),
            shows_date: is_shown(fields, "showDate"),
            shows_number: is_shown(fields, "showPageNumber"),
        }
    }
}

impl NotesMaster {
    fn of(fields: &Fields) -> Self {
        Self {
            is_landscape: is_landscape(fields),
            header: fields.text("header").unwrap_or_default(),
            footer: fields.text("footer").unwrap_or_default(),
            shows_slide: is_shown(fields, "showSlideImage"),
            shows_number: is_shown(fields, "showPageNumber"),
            size: fields.number("bodyFontSize").map_or(USUAL_NOTES_SIZE, |size| notes_size(&size.to_string())),
        }
    }
}

impl Document {
    pub fn handout_master(&self) -> Option<HandoutMaster> {
        self.deck.get::<Fields>(HANDOUT).as_ref().map(HandoutMaster::of)
    }

    pub fn handout_draft(&self) -> HandoutMaster {
        self.handout_master().unwrap_or_else(|| HandoutMaster::of(&Fields::default()))
    }

    pub fn set_handout_master(&mut self, master: &HandoutMaster) -> Result<(), SlideError> {
        self.edit_deck(|deck| {
            let mut fields = deck.get::<Fields>(HANDOUT).unwrap_or_default();
            fields.set("slidesPerPage", &master.per_page)?;
            fields.set("orientation", direction(master.is_landscape))?;
            fields.set("header", &master.header)?;
            fields.set("footer", &master.footer)?;
            fields.set("showDate", &master.shows_date)?;
            fields.set("showPageNumber", &master.shows_number)?;
            deck.set(HANDOUT, &fields)
        })
    }

    pub fn notes_master(&self) -> Option<NotesMaster> {
        self.deck.get::<Fields>(NOTES).as_ref().map(NotesMaster::of)
    }

    pub fn notes_draft(&self) -> NotesMaster {
        self.notes_master().unwrap_or_else(|| NotesMaster::of(&Fields::default()))
    }

    pub fn set_notes_master(&mut self, master: &NotesMaster) -> Result<(), SlideError> {
        self.edit_deck(|deck| {
            let mut fields = deck.get::<Fields>(NOTES).unwrap_or_default();
            fields.set("orientation", direction(master.is_landscape))?;
            fields.set("header", &master.header)?;
            fields.set("footer", &master.footer)?;
            fields.set("showSlideImage", &master.shows_slide)?;
            fields.set("showPageNumber", &master.shows_number)?;
            fields.set("bodyFontSize", &master.size)?;
            deck.set(NOTES, &fields)
        })
    }

    pub fn notes_edges(&self) -> (String, String) {
        let master = self.notes_draft();
        let shared = self.deck.get::<Fields>("headerFooter").unwrap_or_default();
        let or_shared = |own: String, key: &str| if own.is_empty() { shared.text(key).unwrap_or_default() } else { own };
        (or_shared(master.header, "notesHeader"), or_shared(master.footer, "notesFooter"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{open, single};

    #[test]
    fn the_handout_master_is_stored_like_the_web_does() {
        let mut document = open(&single(""));
        assert!(document.handout_master().is_none());
        let usual = document.handout_draft();
        assert_eq!((usual.per_page, usual.is_landscape, usual.shows_date, usual.shows_number), (3, false, true, true));
        document.set_handout_master(&HandoutMaster { per_page: 4, is_landscape: true, header: "Công ty A".into(), shows_date: false, ..usual }).unwrap();
        let raw = document.deck.raw(HANDOUT).unwrap().get().to_owned();
        assert_eq!(raw, r#"{"slidesPerPage":4,"orientation":"landscape","header":"Công ty A","footer":"","showDate":false,"showPageNumber":true}"#);
        document.undo();
        assert!(document.handout_master().is_none());
    }

    #[test]
    fn unknown_fields_of_the_masters_survive() {
        let mut document = open(&single(""));
        let mut fields = Fields::default();
        fields.set("later", "x").unwrap();
        fields.set("bodyFontSize", &90).unwrap();
        document.deck.set(NOTES, &fields).unwrap();
        let master = document.notes_master().unwrap();
        assert_eq!((master.size, master.shows_slide), (28, true));
        document.set_notes_master(&NotesMaster { size: notes_size("chữ"), shows_slide: false, ..master }).unwrap();
        let raw = document.deck.raw(NOTES).unwrap().get().to_owned();
        assert!(raw.contains(r#""later":"x""#) && raw.contains(r#""bodyFontSize":12"#) && raw.contains(r#""showSlideImage":false"#), "{raw}");
    }

    #[test]
    fn notes_fall_back_to_the_shared_header_and_footer() {
        let mut document = open(&single(""));
        let mut shared = Fields::default();
        shared.set("notesHeader", "Chung").unwrap();
        shared.set("notesFooter", "Cuối").unwrap();
        document.deck.set("headerFooter", &shared).unwrap();
        let draft = document.notes_draft();
        document.set_notes_master(&NotesMaster { header: "Riêng".into(), ..draft }).unwrap();
        assert_eq!(document.notes_edges(), ("Riêng".to_owned(), "Cuối".to_owned()));
    }
}
