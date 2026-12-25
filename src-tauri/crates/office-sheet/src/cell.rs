use serde::de::{Deserializer, MapAccess, Visitor};
use serde::ser::{SerializeMap, Serializer};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};
use std::fmt;
use std::sync::Arc;

const TEXT: u8 = 1;
const NUMBER: u8 = 2;
const BOOLEAN: u8 = 3;
const FORCED_TEXT: u8 = 4;
const LARGEST_EXACT_INTEGER: f64 = 9_007_199_254_740_992.0;

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Value {
    #[default]
    Empty,
    Text(Arc<str>),
    Number(f64),
    Boolean(bool),
}

impl Value {
    pub fn text(text: &str) -> Self {
        Self::Text(text.into())
    }

    pub fn is_empty(&self) -> bool {
        matches!(self, Self::Empty)
    }

    pub fn as_number(&self) -> Option<f64> {
        match self {
            Self::Number(number) => Some(*number),
            _ => None,
        }
    }

    fn from_json(json: Json) -> Self {
        match json {
            Json::String(text) => Self::Text(text.into()),
            Json::Number(number) => number.as_f64().map_or(Self::Empty, Self::Number),
            Json::Bool(flag) => Self::Boolean(flag),
            _ => Self::Empty,
        }
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Empty => serializer.serialize_none(),
            Self::Text(text) => serializer.serialize_str(text),
            Self::Boolean(flag) => serializer.serialize_bool(*flag),
            Self::Number(number) if number.fract() == 0.0 && number.abs() < LARGEST_EXACT_INTEGER => serializer.serialize_i64(*number as i64),
            Self::Number(number) => serializer.serialize_f64(*number),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum StyleRef {
    #[default]
    None,
    Named(Arc<str>),
    Inline(Arc<Map<String, Json>>),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cell {
    pub value: Value,
    pub formula: Option<Arc<str>>,
    pub shared: Option<Arc<str>>,
    pub kind: Option<u8>,
    pub style: StyleRef,
    pub rest: Option<Box<Map<String, Json>>>,
}

impl Cell {
    pub fn is_formula(&self) -> bool {
        self.formula.is_some() || self.shared.is_some()
    }

    pub fn is_forced_text(&self) -> bool {
        self.kind == Some(FORCED_TEXT)
    }

    pub fn is_blank(&self) -> bool {
        *self == Self::default()
    }

    pub fn shown_value(&self) -> Value {
        match (&self.value, self.kind) {
            (Value::Number(number), Some(BOOLEAN)) => Value::Boolean(*number != 0.0),
            (value, _) => value.clone(),
        }
    }

    pub fn rich_text(&self) -> Option<&Json> {
        self.rest.as_ref()?.get("p").filter(|rich| rich.is_object())
    }

    pub fn custom(&self, key: &str) -> Option<&Json> {
        self.rest.as_ref()?.get("custom")?.get(key)
    }

    pub fn set_value(&mut self, value: Value) {
        self.kind = match value {
            Value::Empty => None,
            Value::Text(_) => Some(TEXT),
            Value::Number(_) => Some(NUMBER),
            Value::Boolean(_) => Some(BOOLEAN),
        };
        self.value = match value {
            Value::Boolean(flag) => Value::Number(f64::from(u8::from(flag))),
            value => value,
        };
    }

    pub fn clear_content(&mut self) {
        self.formula = None;
        self.shared = None;
        self.set_value(Value::Empty);
        if let Some(rest) = &mut self.rest {
            rest.remove("p");
            if rest.is_empty() {
                self.rest = None;
            }
        }
    }

    pub fn replace_content(&mut self, value: Value, formula: Option<Arc<str>>) {
        self.clear_content();
        self.set_value(value);
        self.formula = formula;
    }

    pub fn force_text(&mut self, text: &str) {
        self.replace_content(Value::text(text), None);
        self.kind = Some(FORCED_TEXT);
    }
}

struct CellVisitor;

impl<'de> Visitor<'de> for CellVisitor {
    type Value = Cell;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("a cell")
    }

    fn visit_unit<E>(self) -> Result<Cell, E> {
        Ok(Cell::default())
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Cell, A::Error> {
        let mut cell = Cell::default();
        while let Some(key) = entries.next_key::<String>()? {
            let json: Json = entries.next_value()?;
            match (key.as_str(), json) {
                (_, Json::Null) => {}
                ("v", json @ (Json::String(_) | Json::Number(_) | Json::Bool(_))) => cell.value = Value::from_json(json),
                ("f", Json::String(formula)) => cell.formula = (!formula.is_empty()).then(|| formula.into()),
                ("si", Json::String(shared)) => cell.shared = (!shared.is_empty()).then(|| shared.into()),
                ("t", json) => cell.kind = json.as_u64().and_then(|kind| u8::try_from(kind).ok()),
                ("s", Json::String(name)) => cell.style = StyleRef::Named(name.into()),
                ("s", Json::Object(style)) => cell.style = StyleRef::Inline(style.into()),
                (_, json) => {
                    cell.rest.get_or_insert_default().insert(key, json);
                }
            }
        }
        Ok(cell)
    }
}

impl<'de> Deserialize<'de> for Cell {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(CellVisitor)
    }
}

impl Serialize for Cell {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut entries = serializer.serialize_map(None)?;
        if !self.value.is_empty() {
            entries.serialize_entry("v", &self.value)?;
        }
        if let Some(formula) = &self.formula {
            entries.serialize_entry("f", formula.as_ref())?;
        }
        if let Some(shared) = &self.shared {
            entries.serialize_entry("si", shared.as_ref())?;
        }
        if let Some(kind) = self.kind {
            entries.serialize_entry("t", &kind)?;
        }
        match &self.style {
            StyleRef::None => {}
            StyleRef::Named(name) => entries.serialize_entry("s", name.as_ref())?,
            StyleRef::Inline(style) => entries.serialize_entry("s", style.as_ref())?,
        }
        for (key, json) in self.rest.iter().flat_map(|rest| rest.iter()) {
            entries.serialize_entry(key, json)?;
        }
        entries.end()
    }
}
