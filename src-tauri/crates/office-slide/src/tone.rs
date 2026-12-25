use office_paint::Bitmap;

const RED: f32 = 0.2126;
const GREEN: f32 = 0.7152;
const BLUE: f32 = 0.0722;
const CONTRAST: f32 = 4.0;
const MIDDLE: f32 = 127.5;
const CHANNELS: usize = 4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tone {
    #[default]
    Color,
    Gray,
    BlackWhite,
}

impl Tone {
    pub const ALL: [(Self, &'static str); 3] = [(Self::Color, "Màu"), (Self::Gray, "Thang xám"), (Self::BlackWhite, "Đen trắng")];

    fn gray(self, [red, green, blue, _]: [u8; CHANNELS]) -> u8 {
        let light = f32::from(red) * RED + f32::from(green) * GREEN + f32::from(blue) * BLUE;
        let light = if self == Self::BlackWhite { (light - MIDDLE) * CONTRAST + MIDDLE } else { light };
        light.round().clamp(0.0, 255.0) as u8
    }

    pub fn applied(self, bitmap: Bitmap) -> Bitmap {
        if self == Self::Color {
            return bitmap;
        }
        let mut pixels = bitmap.pixels().to_vec();
        for pixel in pixels.as_chunks_mut::<CHANNELS>().0 {
            let gray = self.gray(*pixel);
            pixel[..CHANNELS - 1].fill(gray);
        }
        Bitmap::from_premultiplied(bitmap.width(), bitmap.height(), pixels).unwrap_or(bitmap)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(tone: Tone, pixel: [u8; 4]) -> [u8; 4] {
        tone.applied(Bitmap::from_premultiplied(1, 1, pixel.to_vec()).unwrap()).pixels().try_into().unwrap()
    }

    #[test]
    fn colours_become_gray_or_black_and_white() {
        let red = [255, 0, 0, 255];
        assert_eq!(seen(Tone::Color, red), red);
        assert_eq!(seen(Tone::Gray, red), [54, 54, 54, 255]);
        assert_eq!(seen(Tone::BlackWhite, red), [0, 0, 0, 255]);
        assert_eq!(seen(Tone::BlackWhite, [250, 204, 21, 255]), [255, 255, 255, 255]);
        assert_eq!(seen(Tone::Gray, [255, 255, 255, 255]), [255, 255, 255, 255]);
    }
}
