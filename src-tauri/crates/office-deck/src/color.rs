use crate::js;
use crate::named_colors::NAMED;

pub type Rgb = [f64; 3];
pub const PERCENT: f64 = 100_000.0;
pub const FULL_CIRCLE: f64 = 21_600_000.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rgba {
    pub rgb: Rgb,
    pub alpha: f64,
}

impl Rgba {
    pub fn css(&self) -> String {
        const OPAQUE: f64 = 0.995;
        if self.alpha >= OPAQUE {
            return format!("#{}", hex(self.rgb));
        }
        let [red, green, blue] = self.rgb;
        format!("rgba({red}, {green}, {blue}, {})", js::text_of(js::hundredth(self.alpha)))
    }

    pub fn hex(&self) -> String {
        hex(self.rgb)
    }
}

pub fn from_hex(text: &str) -> Option<Rgb> {
    if text.len() != 6 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let value = u32::from_str_radix(text, 16).ok()?;
    Some([16, 8, 0].map(|shift| f64::from((value >> shift) & 0xff)))
}

pub fn hex(rgb: Rgb) -> String {
    rgb.iter().map(|value| format!("{:02X}", js::round(*value).clamp(0.0, 255.0) as u8)).collect()
}

pub fn whole(rgb: Rgb) -> Rgb {
    rgb.map(|value| js::round(value).clamp(0.0, 255.0))
}

pub fn preset(name: &str) -> Rgb {
    let name = name.to_lowercase();
    let full = match name.get(..3) {
        Some("med") if !name.starts_with("medium") => format!("medium{}", &name[3..]),
        _ if name.starts_with("dk") => format!("dark{}", &name[2..]),
        _ if name.starts_with("lt") => format!("light{}", &name[2..]),
        _ => name,
    };
    NAMED.iter().find(|(key, _)| *key == full).and_then(|(_, value)| from_hex(value)).unwrap_or_default()
}

pub fn to_hsl(rgb: Rgb) -> [f64; 3] {
    let [red, green, blue] = rgb.map(|value| value / 255.0);
    let max = red.max(green).max(blue);
    let min = red.min(green).min(blue);
    let light = (max + min) / 2.0;
    if max == min {
        return [0.0, 0.0, light];
    }
    let delta = max - min;
    let saturation = if light > 0.5 { delta / (2.0 - max - min) } else { delta / (max + min) };
    let hue = if max == red {
        (green - blue) / delta + if green < blue { 6.0 } else { 0.0 }
    } else if max == green {
        (blue - red) / delta + 2.0
    } else {
        (red - green) / delta + 4.0
    };
    [hue / 6.0, saturation, light]
}

pub fn from_hsl([hue, saturation, light]: [f64; 3]) -> Rgb {
    if saturation == 0.0 {
        return [light * 255.0; 3];
    }
    let high = if light < 0.5 { light * (1.0 + saturation) } else { light + saturation - light * saturation };
    let low = 2.0 * light - high;
    let channel = |turn: f64| {
        let value = turn.rem_euclid(1.0);
        if value < 1.0 / 6.0 {
            low + (high - low) * 6.0 * value
        } else if value < 0.5 {
            high
        } else if value < 2.0 / 3.0 {
            low + (high - low) * (2.0 / 3.0 - value) * 6.0
        } else {
            low
        }
    };
    [hue + 1.0 / 3.0, hue, hue - 1.0 / 3.0].map(|turn| channel(turn) * 255.0)
}

fn to_linear(value: f64) -> f64 {
    let unit = value.clamp(0.0, 255.0) / 255.0;
    if unit <= 0.04045 { unit / 12.92 } else { ((unit + 0.055) / 1.055).powf(2.4) }
}

fn from_linear(value: f64) -> f64 {
    let unit = value.clamp(0.0, 1.0);
    255.0 * if unit <= 0.003_130_8 { unit * 12.92 } else { 1.055 * unit.powf(1.0 / 2.4) - 0.055 }
}

pub fn gamma(rgb: Rgb) -> Rgb {
    rgb.map(|value| from_linear(value / 255.0))
}

pub fn modify(rgb: Rgb, name: &str, value: Option<&str>) -> Rgb {
    let raw = value.and_then(js::to_number);
    let amount = raw.map_or(1.0, |raw| raw / PERCENT);
    let linearly = |change: &dyn Fn(f64) -> f64| rgb.map(|value| from_linear(change(to_linear(value))));
    match name {
        "tint" => linearly(&|value| value * amount + 1.0 - amount),
        "shade" => linearly(&|value| value * amount),
        "inv" => linearly(&|value| 1.0 - value),
        "gamma" => gamma(rgb),
        "invGamma" => rgb.map(|value| 255.0 * to_linear(value)),
        "gray" => [rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11; 3],
        "comp" => {
            let [hue, saturation, light] = to_hsl(rgb);
            from_hsl([hue + 0.5, saturation, light])
        }
        _ => raw.map_or(rgb, |raw| adjust_part(rgb, name, raw)),
    }
}

fn adjust_part(rgb: Rgb, name: &str, raw: f64) -> Rgb {
    let (part, operation) = match (name.strip_suffix("Mod"), name.strip_suffix("Off")) {
        (Some(part), _) => (part, "Mod"),
        (_, Some(part)) => (part, "Off"),
        _ => (name, ""),
    };
    let adjust = |current: f64, value: f64| match operation {
        "Mod" => current * value,
        "Off" => current + value,
        _ => value,
    };
    if let Some(index) = ["red", "green", "blue"].iter().position(|item| *item == part) {
        let mut linear = rgb.map(to_linear);
        linear[index] = adjust(linear[index], raw / PERCENT);
        return linear.map(from_linear);
    }
    let Some(index) = ["hue", "sat", "lum"].iter().position(|item| *item == part) else { return rgb };
    let mut hsl = to_hsl(rgb);
    let scale = if part == "hue" && operation != "Mod" { FULL_CIRCLE } else { PERCENT };
    hsl[index] = adjust(hsl[index], raw / scale);
    hsl[1] = hsl[1].max(0.0);
    hsl[2] = hsl[2].clamp(0.0, 1.0);
    from_hsl(hsl).map(|value| value.clamp(0.0, 255.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_short_names_and_modifiers() {
        assert_eq!(hex(preset("dkBlue")), "00008B");
        assert_eq!(hex(preset("medAquamarine")), "66CDAA");
        assert_eq!(hex(preset("unknown")), "000000");
        assert_eq!(hex(modify(from_hex("4472C4").expect("hex"), "lumMod", Some("75000"))), "2F5597");
        assert_eq!(hex(modify([255.0, 0.0, 0.0], "comp", None)), "00FFFF");
    }
}
