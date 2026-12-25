use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::{DynamicImage, RgbaImage};
use office_paint::Bitmap;

const QUALITY: u8 = 92;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PictureKind {
    Jpeg,
    Webp,
}

pub fn encoded(bitmap: &Bitmap, kind: PictureKind) -> Result<Vec<u8>, String> {
    let picture = RgbaImage::from_raw(bitmap.width(), bitmap.height(), bitmap.pixels().to_vec()).ok_or("the page picture has the wrong size")?;
    let picture = DynamicImage::ImageRgba8(picture).into_rgb8();
    let mut file = Vec::new();
    let done = match kind {
        PictureKind::Jpeg => picture.write_with_encoder(JpegEncoder::new_with_quality(&mut file, QUALITY)),
        PictureKind::Webp => picture.write_with_encoder(WebPEncoder::new_lossless(&mut file)),
    };
    done.map_err(|error| error.to_string())?;
    Ok(file)
}
