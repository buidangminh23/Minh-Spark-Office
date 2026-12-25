use super::frame::Ease;
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::slide::Slide;
use std::sync::Arc;

const NAMED: &str = "!!";

struct Pair {
    id: ElementId,
    from: [f64; 6],
    to: [f64; 6],
}

pub struct Morph {
    slide: Arc<Slide>,
    pairs: Vec<Pair>,
}

const KEYS: [&str; 6] = ["x", "y", "width", "height", "rotation", "opacity"];

fn shape_of(element: &Element) -> [f64; 6] {
    let frame = element.frame();
    [frame.x, frame.y, frame.width, frame.height, element.rotation(), element.opacity()]
}

fn is_like(one: &Element, two: &Element) -> bool {
    let same = |key: &str| one.fields.text(key) == two.fields.text(key);
    ["type", "shapeType", "text", "src", "chartTitle"].into_iter().all(same)
}

impl Morph {
    pub fn new(from: &Slide, to: &Arc<Slide>) -> Self {
        let mut pool: Vec<&Arc<Element>> = from.elements.iter().collect();
        let mut pairs = Vec::new();
        for target in &to.elements {
            let name = target.fields.text("name").filter(|name| name.starts_with(NAMED));
            let place = pool.iter().position(|element| element.id == target.id);
            let place = place.or_else(|| pool.iter().position(|element| name.is_some() && element.fields.text("name") == name));
            let Some(place) = place.or_else(|| pool.iter().position(|element| is_like(element, target))) else { continue };
            pairs.push(Pair { id: target.id.clone(), from: shape_of(pool.remove(place)), to: shape_of(target) });
        }
        Self { slide: to.clone(), pairs }
    }

    pub fn at(&self, share: f32) -> Result<Slide, SlideError> {
        let part = f64::from(Ease::SMOOTH.at(share));
        let mut slide = self.slide.as_ref().clone();
        for pair in self.pairs.iter().filter(|pair| pair.from != pair.to) {
            let Some(index) = slide.index_of(&pair.id) else { continue };
            let mut fields = slide.elements[index].fields.clone();
            for (key, (from, to)) in KEYS.into_iter().zip(pair.from.into_iter().zip(pair.to)) {
                fields.set_number(key, from + (to - from) * part)?;
            }
            slide.elements[index] = Element::new(fields)?.into();
        }
        Ok(slide)
    }
}
