use serde_json::{Map, Number, Value};

pub type Object = Map<String, Value>;

const SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

pub fn round_to(value: f64, steps: f64) -> f64 {
    round(value * steps) / steps
}

pub fn tenth(value: f64) -> f64 {
    round_to(value, 10.0)
}

pub fn hundredth(value: f64) -> f64 {
    round_to(value, 100.0)
}

pub fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= SAFE_INTEGER {
        return Value::from(value as i64);
    }
    Number::from_f64(value).map_or(Value::Null, Value::Number)
}

pub fn text_of(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() <= SAFE_INTEGER {
        return (value as i64).to_string();
    }
    value.to_string()
}

fn sign_length(text: &str) -> usize {
    usize::from(text.starts_with(['+', '-']))
}

fn digits(text: &str) -> usize {
    text.bytes().take_while(u8::is_ascii_digit).count()
}

pub fn parse_int(text: &str) -> Option<f64> {
    let text = text.trim_start();
    let sign = sign_length(text);
    let count = digits(&text[sign..]);
    if count == 0 {
        return None;
    }
    text[..sign + count].parse().ok()
}

pub fn parse_float(text: &str) -> Option<f64> {
    let text = text.trim_start();
    let sign = sign_length(text);
    let whole = digits(&text[sign..]);
    let rest = &text[sign + whole..];
    let fraction = if rest.starts_with('.') { digits(&rest[1..]) } else { 0 };
    if whole + fraction == 0 {
        return None;
    }
    let end = sign + whole + if fraction > 0 { fraction + 1 } else { 0 };
    text[..end].parse().ok()
}

pub fn to_number(text: &str) -> Option<f64> {
    let text = text.trim();
    if text.is_empty() {
        return Some(0.0);
    }
    text.parse::<f64>().ok().filter(|value| value.is_finite())
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn slice_utf16(text: &str, start: usize, end: usize) -> &str {
    let (mut from, mut to, mut units) = (text.len(), text.len(), 0);
    for (index, character) in text.char_indices() {
        if units >= start && from == text.len() {
            from = index;
        }
        if units >= end {
            to = index;
            break;
        }
        units += character.len_utf16();
    }
    &text[from.min(to)..to]
}

pub trait Fields {
    fn put(&mut self, key: &str, value: impl Into<Value>);
    fn put_number(&mut self, key: &str, value: f64);
    fn put_some<T: Into<Value>>(&mut self, key: &str, value: Option<T>);
    fn put_flag(&mut self, key: &str, value: bool);
}

impl Fields for Object {
    fn put(&mut self, key: &str, value: impl Into<Value>) {
        self.insert(key.to_owned(), value.into());
    }

    fn put_number(&mut self, key: &str, value: f64) {
        self.insert(key.to_owned(), number(value));
    }

    fn put_some<T: Into<Value>>(&mut self, key: &str, value: Option<T>) {
        if let Some(value) = value {
            self.insert(key.to_owned(), value.into());
        }
    }

    fn put_flag(&mut self, key: &str, value: bool) {
        if value {
            self.insert(key.to_owned(), Value::Bool(true));
        }
    }
}

pub trait Lookup {
    fn object(&self) -> Option<&Object>;

    fn text(&self, key: &str) -> Option<&str> {
        self.object()?.get(key)?.as_str()
    }

    fn filled(&self, key: &str) -> Option<&str> {
        self.text(key).filter(|text| !text.is_empty())
    }

    fn float(&self, key: &str) -> Option<f64> {
        self.object()?.get(key)?.as_f64()
    }

    fn flag(&self, key: &str) -> bool {
        self.object().and_then(|object| object.get(key)).and_then(Value::as_bool).unwrap_or(false)
    }

    fn list(&self, key: &str) -> &[Value] {
        self.object().and_then(|object| object.get(key)).and_then(Value::as_array).map_or(&[], Vec::as_slice)
    }

    fn part(&self, key: &str) -> Option<&Object> {
        self.object()?.get(key)?.as_object()
    }
}

impl Lookup for Object {
    fn object(&self) -> Option<&Object> {
        Some(self)
    }
}

impl Lookup for Value {
    fn object(&self) -> Option<&Object> {
        self.as_object()
    }
}
