use serde_json::{Map, Number, Value as Json};

pub type Style = Map<String, Json>;

const LARGEST_WHOLE: f64 = 9_007_199_254_740_992.0;

pub fn number(value: f64) -> Json {
    if value.fract() == 0.0 && value.abs() < LARGEST_WHOLE {
        return Json::from(value as i64);
    }
    Number::from_f64(value).map_or(Json::Null, Json::Number)
}

pub fn push_number(out: &mut String, value: f64) {
    out.push_str(&number(value).to_string());
}

pub fn push_text(out: &mut String, text: &str) {
    out.push('"');
    for letter in text.chars() {
        match letter {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            letter if (letter as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", letter as u32)),
            letter => out.push(letter),
        }
    }
    out.push('"');
}
