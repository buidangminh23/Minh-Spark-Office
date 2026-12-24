use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use serde::ser::SerializeSeq;
use serde::{Serialize, Serializer};
use std::sync::Arc;

const ELEMENTS: &str = "elements";

#[derive(Clone, Debug)]
pub struct Slide {
    pub fields: Fields,
    pub elements: Vec<Arc<Element>>,
}

impl Slide {
    pub fn parse(json: &str) -> Result<Self, SlideError> {
        Self::read(Fields::parse(json)?)
    }

    pub fn read(mut fields: Fields) -> Result<Self, SlideError> {
        let elements = match fields.raw(ELEMENTS) {
            Some(raw) => serde_json::from_str::<Vec<Fields>>(raw.get())?,
            None => Vec::new(),
        };
        if fields.raw(ELEMENTS).is_some() {
            fields.set(ELEMENTS, &())?;
        }
        Ok(Self { fields, elements: elements.into_iter().map(|fields| Element::new(fields).map(Arc::new)).collect::<Result<_, _>>()? })
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        self.elements.iter().position(|element| element.id.as_ref() == id)
    }

    pub fn element(&self, id: &str) -> Result<&Arc<Element>, SlideError> {
        self.elements.iter().find(|element| element.id.as_ref() == id).ok_or(SlideError::NoElement)
    }

    pub fn stacked(&self) -> Vec<&Arc<Element>> {
        let mut order: Vec<_> = self.elements.iter().filter(|element| !element.is_hidden()).collect();
        order.sort_by(|one, two| one.stack().total_cmp(&two.stack()));
        order
    }

    pub fn with_groups(&self, ids: &[ElementId]) -> Vec<ElementId> {
        let groups: Vec<String> = self.elements.iter().filter(|element| ids.contains(&element.id)).filter_map(|element| element.group()).collect();
        let wanted = |element: &&Arc<Element>| ids.contains(&element.id) || element.group().is_some_and(|group| groups.contains(&group));
        self.elements.iter().filter(wanted).map(|element| element.id.clone()).collect()
    }
}

struct Elements<'a>(&'a [Arc<Element>]);

impl Serialize for Elements<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut list = serializer.serialize_seq(Some(self.0.len()))?;
        for element in self.0 {
            list.serialize_element(element.as_ref())?;
        }
        list.end()
    }
}

impl Serialize for Slide {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let known = self.fields.raw(ELEMENTS).is_some() || !self.elements.is_empty();
        self.fields.write_with(serializer, ELEMENTS, known.then_some(&Elements(&self.elements)))
    }
}
