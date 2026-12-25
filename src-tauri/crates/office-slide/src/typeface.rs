use crate::document::{Document, Focus, Grouping};
use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ranges::{marks_of, write_marks, MARKS};
use std::collections::BTreeSet;
use std::sync::Arc;

const FAMILY: &str = "fontFamily";
const USUAL: &str = "Segoe UI";
const HOLDERS: [&str; 4] = ["text", "shape", "table", "chart"];

pub fn font_name(stack: Option<&str>) -> String {
    let first = stack.unwrap_or_default().split(',').next().unwrap_or_default().replace(['\'', '"'], "");
    let name = first.trim();
    if name.is_empty() { USUAL.to_owned() } else { name.to_owned() }
}

fn own_font(element: &Element) -> Option<String> {
    let family = element.fields.text(FAMILY);
    let holds = family.is_some() || element.fields.text("type").is_some_and(|kind| HOLDERS.contains(&kind.as_str()));
    holds.then(|| font_name(family.as_deref()))
}

fn mark_fonts(element: &Element) -> Vec<String> {
    marks_of(&element.fields, &element.text()).iter().filter_map(|mark| mark.fields.text(FAMILY)).map(|family| font_name(Some(&family))).collect()
}

fn with_font(element: &Element, (from, to): (&str, &str)) -> Result<Option<Fields>, SlideError> {
    let (has_own, in_marks) = (own_font(element).as_deref() == Some(from), mark_fonts(element).iter().any(|font| font == from));
    if !has_own && !in_marks {
        return Ok(None);
    }
    let family = format!("'{to}', sans-serif");
    let mut fields = element.fields.clone();
    if has_own {
        fields.set(FAMILY, &family)?;
    }
    if in_marks && fields.raw(MARKS).is_some() {
        let text = element.text();
        let mut marks = marks_of(&fields, &text);
        for mark in marks.iter_mut().filter(|mark| mark.fields.text(FAMILY).is_some_and(|known| font_name(Some(&known)) == from)) {
            mark.fields.set(FAMILY, &family)?;
        }
        write_marks(&mut fields, &text, marks)?;
    }
    Ok(Some(fields))
}

impl Document {
    pub fn used_fonts(&self) -> Vec<String> {
        let elements = self.slides.iter().flat_map(|slide| &slide.elements);
        let names: BTreeSet<String> = elements.flat_map(|element| own_font(element).into_iter().chain(mark_fonts(element))).collect();
        names.into_iter().collect()
    }

    pub fn replace_font(&mut self, slide: usize, from: &str, to: &str) -> Result<usize, SlideError> {
        let (mut slides, mut count) = (self.slides.clone(), 0);
        if from == to {
            return Ok(count);
        }
        for page in &mut slides {
            for place in 0..page.elements.len() {
                if let Some(fields) = with_font(&page.elements[place], (from, to))? {
                    Arc::make_mut(page).elements[place] = Element::new(fields)?.into();
                    count += 1;
                }
            }
        }
        if count > 0 {
            self.apply(Grouping::Alone, Focus { slide, elements: Vec::new() }, slides);
        }
        Ok(count)
    }
}
