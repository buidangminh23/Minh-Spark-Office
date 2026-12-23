use crate::error::{CoreError, Result};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

const MAX_WHOLE: f64 = 9_007_199_254_740_991.0;

pub(crate) fn to_firestore(value: &Value) -> Value {
    match value {
        Value::Null => json!({ "nullValue": null }),
        Value::Bool(flag) => json!({ "booleanValue": flag }),
        Value::Number(number) => match number.as_f64() {
            Some(float) if float.fract() == 0.0 && float.abs() <= MAX_WHOLE => json!({ "integerValue": (float as i64).to_string() }),
            _ => json!({ "doubleValue": number }),
        },
        Value::String(text) => json!({ "stringValue": text }),
        Value::Array(items) => json!({ "arrayValue": { "values": items.iter().map(to_firestore).collect::<Vec<_>>() } }),
        Value::Object(fields) => json!({ "mapValue": { "fields": to_fields(fields) } }),
    }
}

pub(crate) fn to_fields(fields: &Map<String, Value>) -> Value {
    Value::Object(fields.iter().map(|(key, value)| (key.clone(), to_firestore(value))).collect())
}

fn number(text: &str) -> Result<Value> {
    text.parse::<i64>().map(Value::from).map_err(|_| CoreError::invalid_data("integer value"))
}

fn from_firestore(value: Value) -> Result<Value> {
    let invalid = || CoreError::invalid_data("Firestore value");
    let Value::Object(wrapper) = value else {
        return Err(invalid());
    };
    let (kind, value) = wrapper.into_iter().next().ok_or_else(invalid)?;
    match (kind.as_str(), value) {
        ("nullValue", _) => Ok(Value::Null),
        ("integerValue", Value::String(text)) => number(&text),
        ("booleanValue" | "doubleValue" | "stringValue" | "timestampValue" | "integerValue", value) => Ok(value),
        ("mapValue", Value::Object(mut map)) => from_fields(map.remove("fields").unwrap_or_else(|| json!({}))),
        ("arrayValue", Value::Object(mut list)) => match list.remove("values") {
            Some(Value::Array(items)) => items.into_iter().map(from_firestore).collect::<Result<Vec<_>>>().map(Value::Array),
            _ => Ok(json!([])),
        },
        _ => Err(invalid()),
    }
}

pub(crate) fn from_fields(fields: Value) -> Result<Value> {
    let Value::Object(fields) = fields else {
        return Err(CoreError::invalid_data("Firestore fields"));
    };
    Ok(Value::Object(fields.into_iter().map(|(key, value)| Ok((key, from_firestore(value)?))).collect::<Result<Map<_, _>>>()?))
}

pub(crate) fn micros(timestamp: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(timestamp).map_or(0, |time| time.timestamp_micros())
}

pub(crate) mod rpc {
    use super::*;

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct ListenRequest {
        #[prost(string, tag = "1")]
        pub database: String,
        #[prost(message, optional, tag = "2")]
        pub add_target: Option<Target>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct Target {
        #[prost(message, optional, tag = "2")]
        pub query: Option<QueryTarget>,
        #[prost(bytes = "vec", tag = "4")]
        pub resume_token: Vec<u8>,
        #[prost(int32, tag = "5")]
        pub target_id: i32,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct QueryTarget {
        #[prost(string, tag = "1")]
        pub parent: String,
        #[prost(message, optional, tag = "2")]
        pub structured_query: Option<StructuredQuery>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct StructuredQuery {
        #[prost(message, repeated, tag = "2")]
        pub from: Vec<CollectionSelector>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct CollectionSelector {
        #[prost(string, tag = "2")]
        pub collection_id: String,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct ListenResponse {
        #[prost(oneof = "ResponseType", tags = "2, 3, 5")]
        pub response: Option<ResponseType>,
    }

    #[derive(Clone, PartialEq, prost::Oneof)]
    pub enum ResponseType {
        #[prost(message, tag = "2")]
        TargetChange(TargetChange),
        #[prost(message, tag = "3")]
        DocumentChange(DocumentChange),
        #[prost(message, tag = "5")]
        Filter(ExistenceFilter),
    }

    #[derive(Clone, Copy, PartialEq, Eq, Debug, prost::Enumeration)]
    #[repr(i32)]
    pub enum ChangeType {
        NoChange = 0,
        Add = 1,
        Remove = 2,
        Current = 3,
        Reset = 4,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct TargetChange {
        #[prost(enumeration = "ChangeType", tag = "1")]
        pub change: i32,
        #[prost(int32, repeated, tag = "2")]
        pub target_ids: Vec<i32>,
        #[prost(message, optional, tag = "3")]
        pub cause: Option<Cause>,
        #[prost(bytes = "vec", tag = "4")]
        pub resume_token: Vec<u8>,
        #[prost(message, optional, tag = "6")]
        pub read_time: Option<Timestamp>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct Cause {
        #[prost(int32, tag = "1")]
        pub code: i32,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct ExistenceFilter {
        #[prost(int32, tag = "1")]
        pub target_id: i32,
        #[prost(int32, tag = "2")]
        pub count: i32,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct DocumentChange {
        #[prost(message, optional, tag = "1")]
        pub document: Option<Document>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct Document {
        #[prost(string, tag = "1")]
        pub name: String,
        #[prost(map = "string, message", tag = "2")]
        pub fields: HashMap<String, Field>,
        #[prost(message, optional, tag = "4")]
        pub update_time: Option<Timestamp>,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct Timestamp {
        #[prost(int64, tag = "1")]
        pub seconds: i64,
        #[prost(int32, tag = "2")]
        pub nanos: i32,
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct Field {
        #[prost(oneof = "FieldType", tags = "17, 6")]
        pub value: Option<FieldType>,
    }

    #[derive(Clone, PartialEq, prost::Oneof)]
    pub enum FieldType {
        #[prost(message, tag = "6")]
        Map(MapField),
        #[prost(string, tag = "17")]
        Text(String),
    }

    #[derive(Clone, PartialEq, prost::Message)]
    pub struct MapField {
        #[prost(map = "string, message", tag = "1")]
        pub fields: HashMap<String, Field>,
    }

    impl Timestamp {
        pub fn micros(&self) -> i64 {
            self.seconds * 1_000_000 + i64::from(self.nanos) / 1_000
        }
    }

    impl Field {
        pub fn text(&self) -> Option<&str> {
            match &self.value {
                Some(FieldType::Text(text)) => Some(text),
                _ => None,
            }
        }

        pub fn get(&self, key: &str) -> Option<&Field> {
            match &self.value {
                Some(FieldType::Map(map)) => map.fields.get(key),
                _ => None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_values_survive_the_firestore_wrapping() {
        let plain = json!({ "a": null, "b": true, "c": 5, "d": 1.5, "e": "x", "f": { "g": [1, "y"], "h": {} } });
        let Value::Object(fields) = &plain else { unreachable!() };
        assert_eq!(from_fields(to_fields(fields)).unwrap(), plain);
        assert_eq!(to_firestore(&json!(1734940000000.0)), json!({ "integerValue": "1734940000000" }));
    }
}
