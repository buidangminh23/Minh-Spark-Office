use super::edits::{listed, mirrored};
use super::timeline::sequence;
use crate::document::{Document, Grouping};
use crate::element::ElementId;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;

#[derive(Clone, Debug)]
pub struct AnimationBrush {
    source: ElementId,
    animation: Fields,
}

impl Document {
    pub fn animation_brush(&self, slide: usize, id: &ElementId) -> Option<AnimationBrush> {
        let animation = listed(self.element(slide, id).ok()?).into_iter().find(|one| one.text("type").is_some_and(|kind| kind != "none"))?;
        Some(AnimationBrush { source: id.clone(), animation })
    }

    pub fn paint_animation(&mut self, slide: usize, ids: &[ElementId], brush: &AnimationBrush) -> Result<bool, SlideError> {
        let targets: Vec<ElementId> = ids.iter().filter(|id| **id != brush.source).cloned().collect();
        if targets.is_empty() {
            return Ok(false);
        }
        let others = sequence(self.slide(slide)?).into_iter().filter(|entry| !targets.contains(&entry.element.id)).filter_map(|entry| entry.fields.number("order"));
        let last = others.fold(0.0, f64::max);
        self.edit(Grouping::Alone, slide, &targets, |element, fields| {
            let place = targets.iter().position(|id| *id == element.id).unwrap_or_default();
            let mut copy = brush.animation.clone();
            copy.set("id", &fresh("anim"))?;
            copy.set_number("order", last + 1.0 + place as f64)?;
            mirrored(fields, &[copy])
        })?;
        Ok(true)
    }
}
