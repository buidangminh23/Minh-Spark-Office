use crate::document::{Document, Focus, Grouping, SLIDE_HEIGHT};
use crate::element::{Element, ElementId, Kind};
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::layouts::Layout;
use crate::picture_pixels::without_backdrop;
use crate::pictures::size_of;
use std::collections::HashMap;
use std::sync::Arc;

const SOURCE: &str = "src";
const ORIGINAL: &str = "originalSrc";
const PASTED_WIDTH: f64 = 50.0;
const TALLEST: f64 = 80.0;
const WHOLE: f64 = 100.0;
const ALBUM_TOP: f64 = 22.0;
const ALBUM_MOST: (f64, f64) = (90.0, 72.0);

fn stem(name: &str) -> &str {
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

impl Document {
    fn picture_fields(&self, name: &str, url: &str) -> Result<(Fields, [f64; 4]), SlideError> {
        let (width, height) = size_of(url).ok_or_else(|| SlideError::Content("the picture cannot be read".to_owned()))?;
        let page = f64::from(self.aspect().width() / SLIDE_HEIGHT);
        let tall = (PASTED_WIDTH * page * f64::from(height) / f64::from(width)).min(TALLEST);
        let mut fields = placed("img", "image")?;
        fields.set(SOURCE, url)?;
        fields.set("objectFit", "contain")?;
        fields.set("name", name)?;
        fields.set("altText", "")?;
        Ok((fields, [(WHOLE - PASTED_WIDTH) / 2.0, (WHOLE - tall) / 2.0, PASTED_WIDTH, tall]))
    }

    pub fn paste_picture(&mut self, slide: usize, (name, url): (&str, &str)) -> Result<ElementId, SlideError> {
        let (mut fields, frame) = self.picture_fields(name, url)?;
        put_frame(&mut fields, frame)?;
        self.add(slide, fields)
    }

    pub fn add_album(&mut self, after: usize, pictures: &[(String, String)]) -> Result<usize, SlideError> {
        self.slide(after)?;
        let mut slides = self.slides.clone();
        for (index, (name, url)) in pictures.iter().enumerate() {
            let mut page = self.themed_layout(Layout::TitleOnly, slides.len())?;
            for element in &mut page.elements {
                let mut fields = element.fields.clone();
                fields.set("text", stem(name))?;
                *element = Element::new(fields)?.into();
            }
            let (mut fields, [_, _, width, height]) = self.picture_fields(name, url)?;
            let width = width.min(ALBUM_MOST.0);
            put_frame(&mut fields, [(WHOLE - width) / 2.0, ALBUM_TOP, width, height.min(ALBUM_MOST.1)])?;
            page.elements.push(Element::new(fields)?.into());
            slides.insert(after + 1 + index, page.into());
        }
        Ok(self.put_slides(after + 1, slides))
    }

    pub fn clear_backdrop(&mut self, slide: usize, ids: &[ElementId]) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            let Some(source) = fields.text(SOURCE).filter(|_| element.kind == Kind::Image) else { return Ok(()) };
            let cleared = without_backdrop(&source).ok_or_else(|| SlideError::Content("the picture cannot be read".to_owned()))?;
            if fields.text(ORIGINAL).is_none() {
                fields.set(ORIGINAL, &source)?;
            }
            fields.set(SOURCE, &cleared)
        })
    }

    pub fn picture_sources(&self, only: Option<(usize, &[ElementId])>) -> Vec<String> {
        let is_wanted = |slide: usize, element: &Element| element.kind == Kind::Image && only.is_none_or(|(page, ids)| page == slide && ids.contains(&element.id));
        let pages = self.slides.iter().enumerate();
        let mut sources: Vec<String> = pages.flat_map(|(slide, page)| page.elements.iter().filter(move |element| is_wanted(slide, element))).filter_map(|element| element.fields.text(SOURCE)).collect();
        sources.sort_unstable();
        sources.dedup();
        sources
    }

    pub fn swap_sources(&mut self, slide: usize, only: Option<&[ElementId]>, swaps: &HashMap<String, String>) -> Result<usize, SlideError> {
        let (mut slides, mut count) = (self.slides.clone(), 0);
        for (index, page) in slides.iter_mut().enumerate() {
            for place in 0..page.elements.len() {
                let element = &page.elements[place];
                let is_wanted = element.kind == Kind::Image && only.is_none_or(|ids| index == slide && ids.contains(&element.id));
                let Some(fresh) = element.fields.text(SOURCE).filter(|_| is_wanted).and_then(|source| swaps.get(&source)) else { continue };
                let mut fields = element.fields.clone();
                fields.set(SOURCE, fresh)?;
                Arc::make_mut(page).elements[place] = Element::new(fields)?.into();
                count += 1;
            }
        }
        if count > 0 {
            self.apply(Grouping::Alone, Focus { slide, elements: Vec::new() }, slides);
        }
        Ok(count)
    }
}
