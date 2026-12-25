use crate::document::{Document, Grouping};
use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::formatting::strip_keys;
use crate::layouts::{restyled, slide_of, Layout};
use crate::slide::Slide;
use crate::themes::{theme, Look};
use std::sync::Arc;

const RESTORED: [&str; 9] = ["x", "y", "width", "height", "fontFamily", "fontSize", "color", "fontWeight", "textAlign"];
const RUN_KEYS: [&str; 4] = ["fontFamily", "fontSize", "color", "bold"];
const LINE_KEYS: [&str; 1] = ["textAlign"];

fn is_text(element: &Element) -> bool {
    element.fields.text("type").as_deref() == Some("text")
}

fn is_title(element: &Element) -> bool {
    element.fields.flag("isTitle")
}

fn restored(element: &Element, model: &Element) -> Result<Element, SlideError> {
    let (mut fields, text): (Fields, _) = (element.fields.clone(), element.text());
    strip_keys(&mut fields, &text, (&RUN_KEYS, &LINE_KEYS))?;
    for key in RESTORED {
        match model.fields.raw(key) {
            Some(value) => fields.put(key, value.clone()),
            None => fields.remove(key),
        }
    }
    Element::new(fields)
}

impl Document {
    fn model_of(&self, index: usize) -> Result<Slide, SlideError> {
        let wanted = self.slide(index)?.fields.text("layout");
        let base = Look::from(theme(self.deck.text("themeId").as_deref()));
        for layout in Layout::ALL {
            let model = slide_of(layout, index + 1, &base)?;
            if model.fields.text("layout") == wanted {
                return restyled(&model, &base, &self.look());
            }
        }
        restyled(&slide_of(Layout::Blank, index + 1, &base)?, &base, &self.look())
    }

    pub fn reset_slide(&mut self, index: usize) -> Result<(), SlideError> {
        let model = self.model_of(index)?;
        let mut free: Vec<Arc<Element>> = model.elements.iter().filter(|element| is_text(element)).cloned().collect();
        let mut slide = self.slide(index)?.as_ref().clone();
        for element in slide.elements.iter_mut().filter(|element| is_text(element)) {
            if let Some(place) = free.iter().position(|model| is_title(model) == is_title(element)) {
                *element = restored(element, &free.remove(place))?.into();
            }
        }
        if let Some(background) = model.fields.raw("background") {
            slide.fields.put("background", background.clone());
        }
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }
}

#[cfg(test)]
mod tests {
    use crate::samples::{open, text_of};
    use crate::{Aspect, Document, ElementChange, Layout, TextChange};
    use office_paint::Color;

    #[test]
    fn a_slide_goes_back_to_its_layout_and_keeps_its_words() {
        let mut document = Document::new(Aspect::Wide, "office-classic").unwrap();
        let index = document.add_slide(0, Layout::TitleContent).unwrap();
        let fresh = document.slide(index).unwrap().clone();
        let title = fresh.elements[0].id.clone();
        document.add_shape(index, "circle").unwrap();
        document.format_range(index, &title, 0..4, &TextChange::Size(70.0)).unwrap();
        document.format_text(index, std::slice::from_ref(&title), &TextChange::Color(Color::rgb(1, 2, 3))).unwrap();
        document.change(index, std::slice::from_ref(&title), &ElementChange::Rotation(10.0)).unwrap();
        document.set_background(index, Color::BLACK).unwrap();
        let before = text_of(&document);
        document.reset_slide(index).unwrap();
        let again = open(&text_of(&document));
        let (back, first) = (again.slide(index).unwrap(), &fresh.elements[0]);
        for key in ["fontSize", "color", "x", "width", "text"] {
            assert_eq!(back.elements[0].fields.raw(key).map(ToString::to_string), first.fields.raw(key).map(ToString::to_string), "{key}");
        }
        assert_eq!((back.elements.len(), back.elements[0].rotation()), (3, 10.0));
        assert_eq!(again.background(index).unwrap(), open(&text_of(&document)).background(0).unwrap());
        document.undo();
        assert_eq!(text_of(&document), before);
    }
}
