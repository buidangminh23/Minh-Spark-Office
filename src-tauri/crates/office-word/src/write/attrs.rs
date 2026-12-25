use serde_json::Value;

const FULL: f64 = 255.0;

#[derive(Clone, Copy, Debug)]
pub struct Attrs<'a>(pub &'a Value);

pub fn leading_number(text: &str) -> Option<f64> {
    let text = text.trim();
    let end = text.char_indices().find(|(at, letter)| !(letter.is_ascii_digit() || *letter == '.' || (*at == 0 && matches!(letter, '-' | '+')))).map_or(text.len(), |(at, _)| at);
    text[..end].parse().ok()
}

impl<'a> Attrs<'a> {
    pub fn of(node: &'a Value) -> Self {
        Self(&node["attrs"])
    }

    pub fn get(self, name: &str) -> &'a Value {
        &self.0[name]
    }

    pub fn text(self, name: &str) -> &'a str {
        self.get(name).as_str().unwrap_or_default()
    }

    pub fn shown(self, name: &str) -> Option<&'a str> {
        self.get(name).as_str().filter(|text| !text.is_empty())
    }

    pub fn given(self, name: &str) -> Option<f64> {
        let value = self.get(name);
        value.as_f64().or_else(|| value.as_str().and_then(leading_number)).filter(|number| number.is_finite())
    }

    pub fn number(self, name: &str) -> f64 {
        self.given(name).unwrap_or(0.0)
    }

    pub fn flag(self, name: &str) -> bool {
        matches!(self.get(name), Value::Bool(true)) || self.text(name) == "true"
    }

    pub fn denied(self, name: &str) -> bool {
        matches!(self.get(name), Value::Bool(false)) || self.text(name) == "false"
    }

    pub fn color(self, name: &str) -> Option<String> {
        color(self.text(name))
    }
}

pub fn marks(node: &Value) -> impl DoubleEndedIterator<Item = (&str, Attrs<'_>)> {
    node["marks"].as_array().into_iter().flatten().map(|mark| (mark["type"].as_str().unwrap_or_default(), Attrs(&mark["attrs"])))
}

pub fn mark<'a>(node: &'a Value, name: &str) -> Option<Attrs<'a>> {
    marks(node).find(|mark| mark.0 == name).map(|mark| mark.1)
}

pub fn color(value: &str) -> Option<String> {
    let value = value.trim();
    if let Some(digits) = value.strip_prefix('#') {
        let hex = digits.bytes().all(|byte| byte.is_ascii_hexdigit());
        return match digits.len() {
            3 | 4 if hex => Some(digits.chars().take(3).flat_map(|digit| [digit, digit]).collect::<String>().to_uppercase()),
            6 | 8 if hex => Some(digits[..6].to_uppercase()),
            _ => None,
        };
    }
    let inside = value.strip_prefix("rgb")?.trim_start_matches('a').trim().strip_prefix('(')?.strip_suffix(')')?;
    let parts: Vec<f64> = inside.split([',', ' ', '/']).filter_map(leading_number).collect();
    let [red, green, blue] = *parts.get(..3)? else { return None };
    let part = |value: f64| value.round().clamp(0.0, FULL) as u8;
    (parts.get(3) != Some(&0.0)).then(|| format!("{:02X}{:02X}{:02X}", part(red), part(green), part(blue)))
}
