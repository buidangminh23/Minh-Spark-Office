use slint::{Image, Rgba8Pixel, SharedPixelBuffer};

pub(super) const LENS_SIDE: f32 = 180.0;
pub(super) const SPOT_SIDE: f32 = 280.0;
const LENS_POWER: f32 = 2.2;
const RIM: f32 = 3.0;
const RIM_COLOR: [f32; 4] = [0.0, 120.0, 212.0, 255.0];
const PAPER: [f32; 4] = [255.0, 255.0, 255.0, 255.0];
const SPOT_CLEAR: f32 = 120.0;
const SPOT_DARK: f32 = 140.0;
const SHADE: f32 = 0.78 * 255.0;

type Pixels = SharedPixelBuffer<Rgba8Pixel>;

fn round_picture(side: f32, scale: f32, color: impl Fn((f32, f32), f32) -> [f32; 4]) -> Image {
    let length = ((side * scale).round() as u32).max(1);
    let mut pixels = Pixels::new(length, length);
    let middle = length as f32 / 2.0;
    for (index, pixel) in pixels.make_mut_slice().iter_mut().enumerate() {
        let across = ((index as u32 % length) as f32 + 0.5 - middle) / scale;
        let down = ((index as u32 / length) as f32 + 0.5 - middle) / scale;
        let [r, g, b, a] = color((across, down), across.hypot(down)).map(|value| value.round().clamp(0.0, 255.0) as u8);
        *pixel = Rgba8Pixel { r, g, b, a };
    }
    Image::from_rgba8(pixels)
}

fn mixed(from: [f32; 4], to: [f32; 4], share: f32) -> [f32; 4] {
    std::array::from_fn(|index| from[index] + (to[index] - from[index]) * share)
}

fn sampled(page: &Pixels, (x, y): (f32, f32)) -> [f32; 4] {
    let (width, height) = (page.width() as i32, page.height() as i32);
    let pixel = |x: i32, y: i32| {
        if !(0..width).contains(&x) || !(0..height).contains(&y) {
            return PAPER;
        }
        let Rgba8Pixel { r, g, b, .. } = page.as_slice()[(y * width + x) as usize];
        [f32::from(r), f32::from(g), f32::from(b), 255.0]
    };
    let (left, top) = ((x - 0.5).floor(), (y - 0.5).floor());
    let (across, down) = (x - 0.5 - left, y - 0.5 - top);
    let (left, top) = (left as i32, top as i32);
    mixed(mixed(pixel(left, top), pixel(left + 1, top), across), mixed(pixel(left, top + 1), pixel(left + 1, top + 1), across), down)
}

pub(super) fn spot_picture(scale: f32) -> Image {
    round_picture(SPOT_SIDE, scale, |_, reach| [0.0, 0.0, 0.0, SHADE * ((reach - SPOT_CLEAR) / (SPOT_DARK - SPOT_CLEAR)).clamp(0.0, 1.0)])
}

pub(super) fn lens_picture(picture: &Image, stage: (f32, f32), at: (f32, f32), scale: f32) -> Option<Image> {
    let page = picture.to_rgba8().filter(|page| page.width() > 0 && stage.0 > 0.0)?;
    let dense = page.width() as f32 / stage.0;
    let radius = LENS_SIDE / 2.0;
    Some(round_picture(LENS_SIDE, scale, |(across, down), reach| {
        let seen = sampled(&page, ((at.0 + across / LENS_POWER) * dense, (at.1 + down / LENS_POWER) * dense));
        let [r, g, b, a] = if reach > radius - RIM { RIM_COLOR } else { seen };
        [r, g, b, a * ((radius - reach) * scale + 0.5).clamp(0.0, 1.0)]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn middle(picture: &Image) -> Rgba8Pixel {
        let pixels = picture.to_rgba8().unwrap();
        pixels.as_slice()[(pixels.height() / 2 * pixels.width() + pixels.width() / 2) as usize]
    }

    #[test]
    fn the_lens_shows_the_place_under_the_pointer_larger() {
        let mut page = Pixels::new(400, 200);
        page.make_mut_slice().iter_mut().enumerate().for_each(|(index, pixel)| *pixel = if index % 400 < 200 { Rgba8Pixel::new(255, 0, 0, 255) } else { Rgba8Pixel::new(0, 0, 255, 255) });
        let page = Image::from_rgba8(page);
        let lens = |x: f32| lens_picture(&page, (400.0, 200.0), (x, 100.0), 1.0).unwrap();
        assert_eq!((middle(&lens(100.0)).r, middle(&lens(300.0)).b), (255, 255));
        let pixels = lens(170.0).to_rgba8().unwrap();
        let row = &pixels.as_slice()[90 * 180..91 * 180];
        assert_eq!((row[0].b, row[90 + 60].r, row[90 + 72].b), (212, 255, 255));
        assert_eq!(pixels.as_slice()[0].a, 0);
        assert!(lens_picture(&Image::default(), (400.0, 200.0), (0.0, 0.0), 1.0).is_none());
    }

    #[test]
    fn the_spotlight_is_clear_inside_and_dark_outside() {
        let mask = spot_picture(1.0);
        assert_eq!((middle(&mask).a, mask.to_rgba8().unwrap().as_slice()[0].a), (0, 199));
    }
}
