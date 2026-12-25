use crate::PrintError;
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use krilla::image::Image;
use office_paint::Bitmap;

const BYTES_PER_PIXEL: usize = 4;
const OPAQUE: u8 = 255;
const PHOTO_PIXELS: usize = 200_000;
const PHOTO_QUALITY: u8 = 92;

fn straight(pixel: &[u8]) -> [u8; BYTES_PER_PIXEL] {
    let alpha = u16::from(pixel[3]);
    let channel = |value: u8| (u16::from(value) * u16::from(OPAQUE)).checked_div(alpha).map_or(0, |value| value.min(u16::from(OPAQUE)) as u8);
    [channel(pixel[0]), channel(pixel[1]), channel(pixel[2]), pixel[3]]
}

fn photo(bitmap: &Bitmap) -> Result<Image, PrintError> {
    let failed = |error: String| PrintError::Failed(error);
    let colors: Vec<u8> = bitmap.pixels().chunks_exact(BYTES_PER_PIXEL).flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
    let mut file = Vec::new();
    JpegEncoder::new_with_quality(&mut file, PHOTO_QUALITY).encode(&colors, bitmap.width(), bitmap.height(), ExtendedColorType::Rgb8).map_err(|error| failed(error.to_string()))?;
    Image::from_jpeg(file.into(), true).map_err(failed)
}

pub fn image_of(bitmap: &Bitmap) -> Result<Image, PrintError> {
    let pixels = bitmap.pixels();
    let opaque = pixels.chunks_exact(BYTES_PER_PIXEL).all(|pixel| pixel[3] == OPAQUE);
    if opaque && pixels.len() / BYTES_PER_PIXEL > PHOTO_PIXELS {
        return photo(bitmap);
    }
    let colors = pixels.chunks_exact(BYTES_PER_PIXEL).flat_map(straight).collect();
    Ok(Image::from_rgba8(colors, bitmap.width(), bitmap.height()))
}
