use crate::document::{Document, Focus, Grouping, Slides};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use crate::slide::Slide;
use std::sync::Arc;

const SECTIONS: &str = "sections";
const SECTION_OF: &str = "sectionId";
const SHOWS: &str = "customShows";
const SETTINGS: &str = "showSettings";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Section {
    pub id: String,
    pub name: String,
    pub is_closed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CustomShow {
    pub id: String,
    pub name: String,
    pub slides: Vec<usize>,
}

fn section_of(slide: &Slide) -> Option<String> {
    slide.fields.text(SECTION_OF)
}

impl Document {
    fn section_fields(&self) -> Vec<Fields> {
        self.deck.get(SECTIONS).unwrap_or_default()
    }

    pub fn sections(&self) -> Vec<Section> {
        self.section_fields().iter().filter_map(|fields| Some(Section { id: fields.text("id")?, name: fields.text("name").unwrap_or_default(), is_closed: fields.flag("collapsed") })).collect()
    }

    pub fn section_at(&self, slide: usize) -> Option<Section> {
        let id = section_of(self.slides.get(slide)?)?;
        self.sections().into_iter().find(|section| section.id == id)
    }

    fn put_sections(&mut self, slide: usize, sections: &[Fields], slides: Slides) -> Result<(), SlideError> {
        let mut deck = self.deck.clone();
        deck.set(SECTIONS, sections)?;
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn add_section(&mut self, slide: usize) -> Result<(), SlideError> {
        let (mut sections, mut slides) = (self.section_fields(), self.slides.clone());
        let mut section = Fields::default();
        let id = fresh("sec");
        section.set("id", &id)?;
        section.set("name", &format!("Phần {}", sections.len() + 1))?;
        sections.push(section);
        let current = section_of(self.slide(slide)?);
        for slide in slides.iter_mut().skip(slide).filter(|slide| section_of(slide).is_none() || section_of(slide) == current) {
            Arc::make_mut(slide).fields.set(SECTION_OF, &id)?;
        }
        self.put_sections(slide, &sections, slides)
    }

    pub fn rename_section(&mut self, slide: usize, id: &str, name: &str) -> Result<(), SlideError> {
        let mut sections = self.section_fields();
        for section in sections.iter_mut().filter(|section| section.text("id").as_deref() == Some(id)) {
            section.set("name", name)?;
        }
        self.put_sections(slide, &sections, self.slides.clone())
    }

    pub fn remove_sections(&mut self, slide: usize, only: Option<&str>) -> Result<(), SlideError> {
        let is_gone = |id: Option<String>| id.is_some() && (only.is_none() || id.as_deref() == only);
        let kept: Vec<Fields> = self.section_fields().into_iter().filter(|section| !is_gone(section.text("id"))).collect();
        let mut slides = self.slides.clone();
        for slide in slides.iter_mut().filter(|slide| is_gone(section_of(slide))) {
            Arc::make_mut(slide).fields.remove(SECTION_OF);
        }
        self.put_sections(slide, &kept, slides)
    }

    pub fn close_sections(&mut self, slide: usize, closed: bool) -> Result<(), SlideError> {
        let mut sections = self.section_fields();
        for section in &mut sections {
            section.set("collapsed", &closed)?;
        }
        self.put_sections(slide, &sections, self.slides.clone())
    }

    pub(crate) fn slide_id(&self, slide: usize) -> Option<String> {
        self.slides.get(slide)?.fields.text("id")
    }

    pub(crate) fn slide_with(&self, id: &str) -> Option<usize> {
        self.slides.iter().position(|slide| slide.fields.text("id").as_deref() == Some(id))
    }

    pub fn custom_shows(&self) -> Vec<CustomShow> {
        let read = |show: &Fields| {
            let ids = show.get::<Vec<String>>("slideIds").unwrap_or_default();
            Some(CustomShow { id: show.text("id")?, name: show.text("name").unwrap_or_default(), slides: ids.iter().filter_map(|id| self.slide_with(id)).collect() })
        };
        self.deck.get::<Vec<Fields>>(SHOWS).unwrap_or_default().iter().filter_map(read).collect()
    }

    pub fn save_custom_show(&mut self, id: Option<&str>, name: &str, slides: &[usize]) -> Result<(), SlideError> {
        let ids: Vec<String> = slides.iter().filter_map(|slide| self.slide_id(*slide)).collect();
        self.edit_deck(|deck| {
            let mut shows = deck.get::<Vec<Fields>>(SHOWS).unwrap_or_default();
            let place = shows.iter().position(|show| id.is_some() && show.text("id").as_deref() == id);
            let mut show = place.map(|place| shows[place].clone()).unwrap_or_default();
            if place.is_none() {
                show.set("id", &fresh("cs"))?;
            }
            show.set("name", name)?;
            show.set("slideIds", &ids)?;
            match place {
                Some(place) => shows[place] = show,
                None => shows.push(show),
            }
            deck.set(SHOWS, &shows)
        })
    }

    pub fn remove_custom_show(&mut self, id: &str) -> Result<(), SlideError> {
        self.edit_deck(|deck| {
            let shows: Vec<Fields> = deck.get::<Vec<Fields>>(SHOWS).unwrap_or_default().into_iter().filter(|show| show.text("id").as_deref() != Some(id)).collect();
            deck.set(SHOWS, &shows)?;
            let Some(mut settings) = deck.get::<Fields>(SETTINGS).filter(|settings| settings.text("customShowId").as_deref() == Some(id)) else { return Ok(()) };
            settings.remove("customShowId");
            deck.set(SETTINGS, &settings)
        })
    }
}
