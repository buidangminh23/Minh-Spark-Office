use crate::clones::{remap_triggers, Renamed};
use crate::color::css;
use crate::document::{Document, Focus, Grouping};
use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use crate::layouts::{restyled, slide_of, Layout};
use crate::themes::{theme, Look};
use office_paint::Color;
use std::sync::Arc;

pub(crate) fn renamed_comments(comments: Vec<Fields>, renamed: &Renamed) -> Result<Vec<Fields>, SlideError> {
    let rename = |mut comment: Fields| -> Result<Fields, SlideError> {
        comment.set("id", &fresh("cm"))?;
        if let Some(id) = comment.text("elementId").and_then(|id| renamed.get(id.as_str()).cloned()) {
            comment.set("elementId", id.as_ref())?;
        }
        if let Some(mut replies) = comment.get::<Vec<Fields>>("replies") {
            for reply in &mut replies {
                reply.set("id", &fresh("rp"))?;
            }
            comment.set("replies", &replies)?;
        }
        Ok(comment)
    };
    comments.into_iter().map(rename).collect()
}

fn solid(color: Color) -> Result<Fields, SlideError> {
    let mut background = Fields::default();
    background.set("type", "solid")?;
    background.set("value", &css(color))?;
    Ok(background)
}

impl Document {
    pub(crate) fn put_slides(&mut self, index: usize, slides: Vec<Arc<crate::slide::Slide>>) -> usize {
        self.apply(Grouping::Alone, Focus { slide: index, elements: Vec::new() }, slides);
        index
    }

    pub fn add_slide(&mut self, after: usize, layout: Layout) -> Result<usize, SlideError> {
        self.slide(after)?;
        let base = Look::from(theme(self.deck.text("themeId").as_deref()));
        let slide = restyled(&slide_of(layout, self.slides.len() + 1, &base)?, &base, &self.look())?;
        let mut slides = self.slides.clone();
        slides.insert(after + 1, slide.into());
        Ok(self.put_slides(after + 1, slides))
    }

    pub fn duplicate_slide(&mut self, index: usize) -> Result<usize, SlideError> {
        let mut copy = self.slide(index)?.as_ref().clone();
        copy.fields.set("id", &fresh("slide"))?;
        let mut renamed = Renamed::new();
        for element in &mut copy.elements {
            let mut fields = element.fields.clone();
            let id = fresh("el");
            fields.set("id", &id)?;
            renamed.insert(element.id.clone(), id.into());
            *element = Element::new(fields)?.into();
        }
        remap_triggers(&mut copy.elements, &renamed)?;
        if let Some(comments) = copy.fields.get::<Vec<Fields>>("comments") {
            copy.fields.set("comments", &renamed_comments(comments, &renamed)?)?;
        }
        let mut slides = self.slides.clone();
        slides.insert(index + 1, copy.into());
        Ok(self.put_slides(index + 1, slides))
    }

    pub fn delete_slide(&mut self, index: usize) -> Result<usize, SlideError> {
        self.slide(index)?;
        if self.slides.len() == 1 {
            return Err(SlideError::LastSlide);
        }
        let mut slides = self.slides.clone();
        slides.remove(index);
        self.put_slides(index, slides);
        Ok(index.min(self.slides.len() - 1))
    }

    pub fn move_slide(&mut self, from: usize, to: usize) -> Result<usize, SlideError> {
        self.slide(from)?;
        self.slide(to)?;
        if from == to {
            return Ok(to);
        }
        let mut slides = self.slides.clone();
        let moved = slides.remove(from);
        slides.insert(to, moved);
        Ok(self.put_slides(to, slides))
    }

    pub fn is_slide_hidden(&self, index: usize) -> bool {
        self.slides.get(index).is_some_and(|slide| slide.fields.flag("hidden"))
    }

    pub fn hide_slide(&mut self, index: usize, hidden: bool) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        slide.fields.set("hidden", &hidden)?;
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }

    pub fn notes(&self, index: usize) -> Result<String, SlideError> {
        Ok(self.slide(index)?.fields.text("notes").unwrap_or_default())
    }

    pub fn set_notes(&mut self, index: usize, notes: &str) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        let id = slide.fields.text("id").unwrap_or_default();
        slide.fields.set("notes", notes)?;
        self.replace_slide(Grouping::Typing(id.into()), index, Vec::new(), slide)
    }

    pub fn background(&self, index: usize) -> Result<String, SlideError> {
        Ok(self.slide(index)?.fields.get::<Fields>("background").and_then(|background| background.text("value")).unwrap_or_else(|| "#FFFFFF".to_owned()))
    }

    pub fn set_background(&mut self, index: usize, color: Color) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        slide.fields.set("background", &solid(color)?)?;
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }

    pub fn use_background_everywhere(&mut self, index: usize) -> Result<(), SlideError> {
        let Some(background) = self.slide(index)?.fields.raw("background").cloned() else { return Ok(()) };
        let slides = self.slides.iter().map(|slide| {
            let mut slide = slide.as_ref().clone();
            slide.fields.put("background", background.clone());
            slide.into()
        });
        let slides = slides.collect();
        self.put_slides(index, slides);
        Ok(())
    }
}
