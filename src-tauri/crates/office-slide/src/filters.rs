use crate::fields::Fields;
use crate::layer::blur_plane;

const BYTES: usize = 4;
const NEUTRAL_TEMPERATURE: f64 = 6500.0;
const RED: f32 = 0.2126;
const GREEN: f32 = 0.7152;
const BLUE: f32 = 0.0722;

type Matrix = [[f32; 3]; 3];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Filter {
    Linear { slope: f32, offset: f32 },
    Mix(Matrix),
    Blur(f32),
}

pub fn brightness(amount: f64) -> Filter {
    Filter::Linear { slope: amount.max(0.0) as f32, offset: 0.0 }
}

fn contrast(amount: f64) -> Filter {
    let slope = amount.max(0.0) as f32;
    Filter::Linear { slope, offset: 0.5 - slope / 2.0 }
}

fn invert(amount: f64) -> Filter {
    let amount = amount.clamp(0.0, 1.0) as f32;
    Filter::Linear { slope: 1.0 - 2.0 * amount, offset: amount }
}

fn blend(from: Matrix, amount: f32) -> Filter {
    let mut matrix = from;
    for (row, line) in matrix.iter_mut().enumerate() {
        for (column, value) in line.iter_mut().enumerate() {
            let same = if row == column { 1.0 } else { 0.0 };
            *value = same + (*value - same) * amount;
        }
    }
    Filter::Mix(matrix)
}

pub fn saturate(amount: f64) -> Filter {
    blend([[RED, GREEN, BLUE]; 3], 1.0 - amount.max(0.0) as f32)
}

fn sepia(amount: f64) -> Filter {
    blend([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]], amount.clamp(0.0, 1.0) as f32)
}

pub fn hue(degrees: f64) -> Filter {
    let (sin, cos) = (degrees as f32).to_radians().sin_cos();
    Filter::Mix([
        [0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928],
        [0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283],
        [0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072],
    ])
}

fn artistic(name: &str) -> Vec<Filter> {
    let gray = || saturate(0.0);
    match name {
        "blur" => vec![Filter::Blur(3.0)],
        "pencil" => vec![gray(), contrast(2.2), brightness(1.25)],
        "line-drawing" => vec![gray(), contrast(3.0), brightness(1.6)],
        "watercolor" => vec![saturate(1.6), Filter::Blur(1.2), contrast(0.95)],
        "posterize" => vec![contrast(2.0), saturate(1.8)],
        "glow-diffused" => vec![brightness(1.25), Filter::Blur(1.0), saturate(1.2)],
        "film-grain" => vec![contrast(1.2), sepia(0.25)],
        "cement" => vec![saturate(0.4), contrast(1.4), brightness(0.9)],
        "pastel" => vec![saturate(0.6), brightness(1.2), contrast(0.85)],
        "emboss" => vec![gray(), contrast(1.8)],
        "cutout" => vec![contrast(2.4), saturate(2.2), brightness(1.05)],
        _ => Vec::new(),
    }
}

fn temperature(kelvin: f64) -> [Filter; 2] {
    let amount = ((kelvin - NEUTRAL_TEMPERATURE).abs() / 8000.0).min(0.6);
    if kelvin < NEUTRAL_TEMPERATURE {
        return [sepia(amount), saturate(1.0 + amount / 2.0)];
    }
    [hue((amount * 40.0).round()), saturate(1.0 + amount / 3.0)]
}

pub fn filters_of(adjust: &Fields) -> Vec<Filter> {
    let number = |key: &str| adjust.number(key).filter(|value| *value != 0.0);
    let mut filters = Vec::new();
    filters.extend(number("brightness").map(|value| brightness(1.0 + value / 100.0)));
    filters.extend(number("contrast").map(|value| contrast(1.0 + value / 100.0)));
    filters.extend(adjust.number("saturation").filter(|value| *value != 100.0).map(|value| saturate(value / 100.0)));
    filters.extend(number("grayscale").map(|value| saturate(1.0 - value.clamp(0.0, 100.0) / 100.0)));
    filters.extend(number("sepia").map(|value| sepia(value / 100.0)));
    filters.extend(number("hue").map(hue));
    filters.extend(number("invert").map(|value| invert(value / 100.0)));
    filters.extend(number("temperature").filter(|value| *value != NEUTRAL_TEMPERATURE).into_iter().flat_map(temperature));
    filters.extend(number("sharpness").map(|value| if value > 0.0 { contrast(1.0 + value / 250.0) } else { Filter::Blur((-value / 50.0) as f32) }));
    filters.extend(number("blur").map(|value| Filter::Blur(value as f32)));
    filters.extend(adjust.text("artistic").iter().flat_map(|name| artistic(name)));
    filters
}

fn channel(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

impl Filter {
    pub fn apply(&self, pixels: &mut [u8], width: usize, scale: f32) {
        match self {
            Self::Linear { slope, offset } => {
                let table: Vec<u8> = (0..=u8::MAX).map(|value| channel(f32::from(value) / 255.0 * slope + offset)).collect();
                pixels.as_chunks_mut::<BYTES>().0.iter_mut().flat_map(|pixel| &mut pixel[..3]).for_each(|value| *value = table[usize::from(*value)]);
            }
            Self::Mix(matrix) => {
                for pixel in pixels.as_chunks_mut::<BYTES>().0 {
                    let color = [0, 1, 2].map(|index| f32::from(pixel[index]) / 255.0);
                    for (value, row) in pixel.iter_mut().zip(matrix) {
                        *value = channel(row.iter().zip(color).map(|(weight, part)| weight * part).sum());
                    }
                }
            }
            Self::Blur(deviation) => {
                let height = pixels.len() / BYTES / width;
                for part in 0..BYTES {
                    let mut plane: Vec<u8> = pixels.iter().skip(part).step_by(BYTES).copied().collect();
                    blur_plane(&mut plane, width, height, deviation * 2.0 * scale);
                    pixels.iter_mut().skip(part).step_by(BYTES).zip(plane).for_each(|(value, blurred)| *value = blurred);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filtered(adjust: &str, pixel: [u8; 4]) -> [u8; 4] {
        let mut pixels = pixel;
        for filter in filters_of(&Fields::parse(adjust).unwrap()) {
            filter.apply(&mut pixels, 1, 1.0);
        }
        pixels
    }

    #[test]
    fn colours_are_adjusted_like_css() {
        assert_eq!(filtered(r#"{"brightness":50}"#, [100, 0, 200, 9]), [150, 0, 255, 9]);
        assert_eq!(filtered(r#"{"grayscale":100}"#, [255, 0, 0, 255]), [54, 54, 54, 255]);
        assert_eq!(filtered(r#"{"invert":100}"#, [255, 0, 10, 255]), [0, 255, 245, 255]);
        assert_eq!(filtered(r#"{"hue":360}"#, [90, 120, 30, 255]), [90, 120, 30, 255]);
        assert_eq!(filtered(r#"{"brightness":0,"saturation":100}"#, [1, 2, 3, 4]), [1, 2, 3, 4]);
    }
}
