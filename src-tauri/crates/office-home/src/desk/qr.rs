use qrcodegen::{QrCode, QrCodeEcc};

const SIDE: u32 = 512;
const MARGIN: u32 = 1;
const PAPER: u8 = 255;
const BLACK: [u8; 3] = [0; 3];

pub(crate) fn qr_picture(text: &str) -> Option<Vec<u8>> {
    colored_qr(text, BLACK)
}

pub(crate) fn colored_qr(text: &str, ink: [u8; 3]) -> Option<Vec<u8>> {
    let code = QrCode::encode_text(text, QrCodeEcc::Medium).ok()?;
    let cells = u32::try_from(code.size()).ok()? + MARGIN * 2;
    let cell = |place: u32| i32::try_from(place * cells / SIDE).unwrap_or_default() - MARGIN as i32;
    let pixels: Vec<u8> = (0..SIDE * SIDE).flat_map(|place| if code.get_module(cell(place % SIDE), cell(place / SIDE)) { ink } else { [PAPER; 3] }).collect();
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, SIDE, SIDE);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().and_then(|mut writer| writer.write_image_data(&pixels)).ok()?;
    Some(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixels(file: &[u8]) -> Vec<u8> {
        let mut reader = png::Decoder::new(std::io::Cursor::new(file)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels).unwrap();
        pixels
    }

    #[test]
    fn a_code_has_a_quiet_edge_and_a_finder_corner() {
        let pixels = pixels(&qr_picture("https://example.com").unwrap());
        let row = |place: usize| pixels[(place * SIDE as usize + place) * 3];
        assert_eq!((pixels.len(), row(0), row(28)), ((SIDE * SIDE * 3) as usize, PAPER, 0));
    }

    #[test]
    fn a_text_too_long_for_a_code_is_refused() {
        assert!(qr_picture(&"a".repeat(4000)).is_none());
    }
}
