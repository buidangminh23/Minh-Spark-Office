use crate::document::{Document, Focus, Grouping};
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use std::collections::HashMap;
use std::sync::Arc;

const DUPLICATE_OFFSET: f64 = 3.0;
const PASTE_OFFSET: f64 = 4.0;
const TRIGGER: &str = "triggerElementId";

pub type Renamed = HashMap<ElementId, ElementId>;

#[derive(Clone, Debug, Default)]
pub struct Clip(Vec<Arc<Element>>);

impl Clip {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn text(&self) -> String {
        self.0.iter().map(|element| element.text()).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n")
    }
}

pub fn remap_triggers(elements: &mut [Arc<Element>], renamed: &Renamed) -> Result<(), SlideError> {
    for element in elements {
        let Some(mut animations) = element.fields.get::<Vec<Fields>>("animations") else { continue };
        let mut changed = false;
        for animation in &mut animations {
            let Some(id) = animation.text(TRIGGER).and_then(|id| renamed.get(id.as_str()).cloned()) else { continue };
            animation.set(TRIGGER, id.as_ref())?;
            changed = true;
        }
        if changed {
            let mut fields = element.fields.clone();
            fields.set("animations", &animations)?;
            *element = Element::new(fields)?.into();
        }
    }
    Ok(())
}

fn copied(element: &Element, id: &str, groups: &mut HashMap<String, String>, offset: f64) -> Result<Element, SlideError> {
    let mut fields = element.fields.clone();
    fields.set("id", id)?;
    if let Some(mut animations) = fields.get::<Vec<Fields>>("animations") {
        for (index, animation) in animations.iter_mut().enumerate() {
            animation.set("id", &format!("{id}-fx{index}"))?;
        }
        fields.set("animations", &animations)?;
    }
    if let Some(group) = element.group() {
        fields.set("groupId", groups.entry(group).or_insert_with(|| fresh("grp")))?;
    }
    let frame = element.frame();
    fields.set_number("x", (100.0 - frame.width).min(frame.x + offset))?;
    fields.set_number("y", (100.0 - frame.height).min(frame.y + offset))?;
    Element::new(fields)
}

impl Document {
    pub fn copy(&self, slide: usize, ids: &[ElementId]) -> Result<Clip, SlideError> {
        Ok(Clip(self.slide(slide)?.elements.iter().filter(|element| ids.contains(&element.id)).cloned().collect()))
    }

    pub fn paste(&mut self, slide: usize, clip: &Clip) -> Result<Vec<ElementId>, SlideError> {
        self.insert_copies(slide, clip, PASTE_OFFSET)
    }

    pub fn duplicate(&mut self, slide: usize, ids: &[ElementId]) -> Result<Vec<ElementId>, SlideError> {
        let clip = self.copy(slide, ids)?;
        self.insert_copies(slide, &clip, DUPLICATE_OFFSET)
    }

    fn insert_copies(&mut self, slide: usize, clip: &Clip, offset: f64) -> Result<Vec<ElementId>, SlideError> {
        let (mut groups, mut renamed) = (HashMap::new(), Renamed::new());
        let mut copies = Vec::new();
        for element in &clip.0 {
            let copy = copied(element, &fresh("el"), &mut groups, offset)?;
            renamed.insert(element.id.clone(), copy.id.clone());
            copies.push(Arc::new(copy));
        }
        remap_triggers(&mut copies, &renamed)?;
        self.insert(slide, copies)
    }

    pub(crate) fn insert(&mut self, slide: usize, added: Vec<Arc<Element>>) -> Result<Vec<ElementId>, SlideError> {
        let ids: Vec<ElementId> = added.iter().map(|element| element.id.clone()).collect();
        if ids.is_empty() {
            return Ok(ids);
        }
        let mut changed = self.slide(slide)?.as_ref().clone();
        changed.elements.extend(added);
        self.replace_slide(Grouping::Alone, slide, ids.clone(), changed)?;
        Ok(ids)
    }

    pub fn delete(&mut self, slide: usize, ids: &[ElementId]) -> Result<(), SlideError> {
        let mut changed = self.slide(slide)?.as_ref().clone();
        let count = changed.elements.len();
        changed.elements.retain(|element| !ids.contains(&element.id));
        if changed.elements.len() == count {
            return Ok(());
        }
        let mut slides = self.slides.clone();
        slides[slide] = changed.into();
        self.apply(Grouping::Alone, Focus { slide, elements: ids.to_vec() }, slides);
        Ok(())
    }
}
