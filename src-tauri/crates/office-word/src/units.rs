use serde_json::Value;

pub const TWIPS_PER_PX: f64 = 15.0;
pub const TWIPS_PER_PT: f64 = 20.0;
pub const EMU_PER_PX: f64 = 9525.0;
pub const LIST_STEP: f64 = 48.0;
pub const LINE_UNITS: f64 = 240.0;
const PRECISION: f64 = 10_000.0;

pub fn number(value: f64) -> Value {
    let rounded = (value * PRECISION).round() / PRECISION;
    if rounded.fract() == 0.0 && rounded.abs() < i32::MAX as f64 {
        return Value::from(rounded as i64);
    }
    Value::from(rounded)
}

pub fn decimal(value: f64) -> String {
    number(value).to_string()
}

pub fn hex_color(value: Option<&str>) -> Option<String> {
    let value = value?;
    let fits = (3..=8).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit());
    fits.then(|| format!("#{}", value.to_ascii_lowercase()))
}
