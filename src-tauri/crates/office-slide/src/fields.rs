use crate::error::SlideError;
use serde::de::{DeserializeOwned, MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::value::{to_raw_value, RawValue};
use std::fmt;
use std::sync::Arc;

pub type Raw = Arc<RawValue>;

#[derive(Clone, Debug, Default)]
pub struct Fields(Vec<(Arc<str>, Raw)>);

impl Fields {
    pub fn parse(json: &str) -> Result<Self, SlideError> {
        Ok(serde_json::from_str(json)?)
    }

    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(name, _)| name.as_ref())
    }

    pub fn raw(&self, key: &str) -> Option<&Raw> {
        self.0.iter().rev().find(|(name, _)| name.as_ref() == key).map(|(_, raw)| raw)
    }

    pub fn get<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        serde_json::from_str::<Option<T>>(self.raw(key)?.get()).ok().flatten()
    }

    pub fn text(&self, key: &str) -> Option<String> {
        self.get::<String>(key).filter(|text| !text.is_empty())
    }

    pub fn number(&self, key: &str) -> Option<f64> {
        self.raw(key)?.get().parse().ok()
    }

    pub fn flag(&self, key: &str) -> bool {
        self.raw(key).is_some_and(|raw| raw.get() == "true")
    }

    pub fn put(&mut self, key: &str, raw: Raw) {
        match self.0.iter_mut().rev().find(|(name, _)| name.as_ref() == key) {
            Some(entry) => entry.1 = raw,
            None => self.0.push((key.into(), raw)),
        }
    }

    pub fn set<T: Serialize + ?Sized>(&mut self, key: &str, value: &T) -> Result<(), SlideError> {
        self.put(key, raw(value)?);
        Ok(())
    }

    pub fn set_number(&mut self, key: &str, value: f64) -> Result<(), SlideError> {
        self.put(key, number(value)?);
        Ok(())
    }

    pub fn remove(&mut self, key: &str) {
        self.0.retain(|(name, _)| name.as_ref() != key);
    }

    pub fn is_same(&self, other: &Self) -> bool {
        self.0.len() == other.0.len() && self.0.iter().zip(&other.0).all(|(one, two)| one.0 == two.0 && one.1.get() == two.1.get())
    }

    pub fn write_with<S: Serializer, T: Serialize>(&self, serializer: S, key: &str, value: Option<&T>) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        for (name, raw) in &self.0 {
            match value.filter(|_| name.as_ref() == key) {
                Some(value) => map.serialize_entry(name.as_ref(), value)?,
                None => map.serialize_entry(name.as_ref(), raw.as_ref())?,
            }
        }
        if let Some(value) = value.filter(|_| self.raw(key).is_none()) {
            map.serialize_entry(key, value)?;
        }
        map.end()
    }
}

pub fn raw<T: Serialize + ?Sized>(value: &T) -> Result<Raw, SlideError> {
    Ok(to_raw_value(value)?.into())
}

pub fn number(value: f64) -> Result<Raw, SlideError> {
    if !value.is_finite() {
        return Err(SlideError::Content("a size is not a number".to_owned()));
    }
    Ok(RawValue::from_string(value.to_string())?.into())
}

impl Serialize for Fields {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.write_with(serializer, "", None::<&()>)
    }
}

struct FieldsVisitor;

impl<'de> Visitor<'de> for FieldsVisitor {
    type Value = Fields;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Fields, A::Error> {
        let mut fields = Vec::new();
        while let Some(key) = map.next_key::<String>()? {
            fields.push((key.into(), map.next_value::<Box<RawValue>>()?.into()));
        }
        Ok(Fields(fields))
    }
}

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(FieldsVisitor)
    }
}
