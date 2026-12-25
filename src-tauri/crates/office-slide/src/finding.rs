use crate::document::{Document, Focus, Grouping};
use crate::element::Element;
use crate::error::SlideError;
use crate::links::follow_text;
use crate::ranges::{follow_change, Change};
use std::ops::Range;
use std::sync::Arc;

const LONGEST_SAMPLE: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finding {
    pub slide: usize,
    pub text: String,
    pub count: usize,
}

pub(crate) fn folded(text: &str, exact: bool) -> (String, Vec<usize>) {
    let (mut shown, mut places) = (String::with_capacity(text.len()), Vec::with_capacity(text.len() + 1));
    for (at, letter) in text.char_indices() {
        let lower = letter.to_lowercase().next().filter(|_| !exact && letter.to_lowercase().count() == 1).unwrap_or(letter);
        shown.push(lower);
        places.resize(shown.len(), at);
    }
    places.push(text.len());
    (shown, places)
}

fn matches(text: &str, wanted: &str, exact: bool) -> Vec<Range<usize>> {
    if wanted.is_empty() {
        return Vec::new();
    }
    let ((text, places), (wanted, _)) = (folded(text, exact), folded(wanted, exact));
    text.match_indices(&wanted).map(|(start, found)| places[start]..places[start + found.len()]).collect()
}

fn swapped(text: &str, found: &[Range<usize>], with: &str) -> String {
    let mut changed = text.to_owned();
    found.iter().rev().for_each(|range| changed.replace_range(range.clone(), with));
    changed
}

pub(crate) fn cells(element: &Element) -> Vec<Vec<Option<String>>> {
    element.fields.get("tableData").unwrap_or_default()
}

fn replaced(element: &Element, (wanted, with, exact): (&str, &str, bool)) -> Result<Option<(Element, usize)>, SlideError> {
    let mut fields = element.fields.clone();
    let (mut count, mut text) = (0, element.text());
    for range in matches(&text, wanted, exact).into_iter().rev() {
        let next = swapped(&text, std::slice::from_ref(&range), with);
        follow_text(&mut fields, &text, &next)?;
        follow_change(&mut fields, &text, &next, &Change { range, text: with })?;
        text = next;
        count += 1;
    }
    if count > 0 {
        fields.set("text", &text)?;
    }
    let (mut data, before) = (cells(element), count);
    for cell in data.iter_mut().flatten().flatten() {
        let found = matches(cell, wanted, exact);
        count += found.len();
        *cell = swapped(cell, &found, with);
    }
    if count > before {
        fields.set("tableData", &data)?;
    }
    Ok(if count > 0 { Some((Element::new(fields)?, count)) } else { None })
}

impl Document {
    pub fn find(&self, wanted: &str, exact: bool) -> Vec<Finding> {
        let texts = |element: &Arc<Element>| std::iter::once(element.text()).chain(cells(element).into_iter().flatten().flatten()).collect::<Vec<_>>();
        let found = |(slide, text): (usize, String)| {
            let count = matches(&text, wanted, exact).len();
            (count > 0).then(|| Finding { slide, text: text.chars().take(LONGEST_SAMPLE).collect(), count })
        };
        self.slides.iter().enumerate().flat_map(|(index, slide)| slide.elements.iter().flat_map(texts).map(move |text| (index, text))).filter_map(found).collect()
    }

    pub fn replace_all(&mut self, slide: usize, wanted: &str, with: &str, exact: bool) -> Result<usize, SlideError> {
        let (mut slides, mut total) = (self.slides.clone(), 0);
        for slide in &mut slides {
            let changed: Vec<(usize, (Element, usize))> = slide.elements.iter().enumerate().filter_map(|(index, element)| replaced(element, (wanted, with, exact)).transpose().map(|found| found.map(|found| (index, found)))).collect::<Result<_, _>>()?;
            for (index, (element, count)) in changed {
                Arc::make_mut(slide).elements[index] = element.into();
                total += count;
            }
        }
        if total > 0 {
            self.apply(Grouping::Alone, Focus { slide, elements: Vec::new() }, slides);
        }
        Ok(total)
    }
}
