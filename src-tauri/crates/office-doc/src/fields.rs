use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::value::{to_raw_value, RawValue};
use serde_json::Value as Json;
use std::fmt;

const HOLLOW: [&str; 6] = ["null", "false", "\"\"", "0", "[]", "{}"];

#[derive(Clone, Debug, Default)]
pub struct Fields(Vec<(Box<str>, Box<RawValue>)>);

struct FieldsVisitor;

impl<'de> Visitor<'de> for FieldsVisitor {
    type Value = Fields;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Fields, A::Error> {
        let mut fields = Vec::new();
        while let Some((key, value)) = map.next_entry::<String, Box<RawValue>>()? {
            fields.push((key.into_boxed_str(), value));
        }
        Ok(Fields(fields))
    }
}

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(FieldsVisitor)
    }
}

impl PartialEq for Fields {
    fn eq(&self, other: &Self) -> bool {
        self.0.len() == other.0.len() && self.iter().zip(other.iter()).all(|(left, right)| left == right)
    }
}

impl Fields {
    pub fn parse(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(key, value)| (&**key, value.get()))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn raw(&self, key: &str) -> Option<&str> {
        self.iter().find(|field| field.0 == key).map(|field| field.1)
    }

    pub fn has(&self, key: &str) -> bool {
        self.raw(key).is_some_and(|value| !HOLLOW.contains(&value))
    }

    pub fn json(&self, key: &str) -> Option<Json> {
        self.raw(key).and_then(|value| serde_json::from_str(value).ok())
    }

    pub fn text(&self, key: &str) -> Option<String> {
        let value = self.raw(key)?;
        value.starts_with('"').then(|| serde_json::from_str(value).ok()).flatten()
    }

    pub fn number(&self, key: &str) -> Option<f64> {
        let value = self.raw(key)?;
        let number: f64 = value.trim_matches('"').trim().parse().ok()?;
        number.is_finite().then_some(number)
    }

    pub fn flag(&self, key: &str) -> bool {
        self.raw(key) == Some("true")
    }

    pub fn without(&self, keys: &[&str]) -> Self {
        Self(self.0.iter().filter(|field| !keys.contains(&&*field.0)).cloned().collect())
    }

    pub fn put(&mut self, key: &str, value: Box<RawValue>) {
        match self.0.iter_mut().find(|field| &*field.0 == key) {
            Some(field) => field.1 = value,
            None => self.0.push((key.into(), value)),
        }
    }

    pub fn set(&mut self, key: &str, value: &Json) {
        if value.is_null() && self.raw(key).is_none() {
            return;
        }
        if let Ok(raw) = to_raw_value(value) {
            self.put(key, raw);
        }
    }
}

impl<const N: usize> From<[(&str, Json); N]> for Fields {
    fn from(entries: [(&str, Json); N]) -> Self {
        let mut fields = Self::default();
        for (key, value) in entries {
            if let Ok(raw) = to_raw_value(&value) {
                fields.put(key, raw);
            }
        }
        fields
    }
}
