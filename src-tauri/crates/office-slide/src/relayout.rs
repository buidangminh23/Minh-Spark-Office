use crate::document::{Document, Grouping};
use crate::element::Element;
use crate::error::SlideError;
use crate::layouts::Layout;
use crate::reset::{is_text, is_title};
use std::sync::Arc;

const PLACE: [&str; 4] = ["x", "y", "width", "height"];

fn placed_at(element: &Element, holder: &Element) -> Result<Element, SlideError> {
    let mut fields = element.fields.clone();
    for key in PLACE {
        if let Some(value) = holder.fields.raw(key) {
            fields.put(key, value.clone());
        }
    }
    Element::new(fields)
}

impl Document {
    pub fn layout_of(&self, index: usize) -> Option<Layout> {
        let name = self.slide(index).ok()?.fields.text("layout")?;
        Layout::ALL.into_iter().find(|layout| layout.name() == name)
    }

    pub fn change_layout(&mut self, index: usize, layout: Layout) -> Result<(), SlideError> {
        let (before, next) = (self.model_of(index)?, self.themed_layout(layout, index)?);
        let samples: Vec<String> = before.elements.iter().filter(|element| is_text(element) && !is_title(element)).map(|element| element.text()).collect();
        let mut free: Vec<Arc<Element>> = next.elements.iter().filter(|element| is_text(element)).cloned().collect();
        let mut slide = self.slide(index)?.as_ref().clone();
        let mut kept: Vec<Arc<Element>> = Vec::with_capacity(slide.elements.len());
        for element in std::mem::take(&mut slide.elements) {
            let place = free.iter().position(|holder| is_text(&element) && is_title(holder) == is_title(&element));
            match place {
                Some(place) => kept.push(placed_at(&element, &free.remove(place))?.into()),
                None if is_text(&element) && !is_title(&element) && samples.contains(&element.text()) => {}
                None => kept.push(element),
            }
        }
        kept.extend(free);
        slide.elements = kept;
        slide.fields.set("layout", layout.name())?;
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }
}
