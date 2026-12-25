use crate::edit::{empty_page, seen_size};
use crate::tree::{draw_over, insert_page, load, own_resource, page_at, page_ids, save};
use crate::PdfError;
use image::{ColorType, ImageDecoder, ImageFormat, ImageReader};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use std::io::Cursor;

const MARGIN: f32 = 36.0;
const EIGHT_BITS: i64 = 8;

fn sheet(size: (u32, u32), space: &str) -> Dictionary {
    dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => size.0, "Height" => size.1, "ColorSpace" => Object::Name(space.into()), "BitsPerComponent" => EIGHT_BITS }
}

fn kept_jpeg(bytes: &[u8]) -> Option<((u32, u32), Stream)> {
    let decoder = image::codecs::jpeg::JpegDecoder::new(Cursor::new(bytes)).ok()?;
    let space = match decoder.color_type() {
        ColorType::L8 => "DeviceGray",
        ColorType::Rgb8 => "DeviceRGB",
        _ => return None,
    };
    let mut picture = sheet(decoder.dimensions(), space);
    picture.set("Filter", "DCTDecode");
    Some((decoder.dimensions(), Stream::new(picture, bytes.to_vec()).with_compression(false)))
}

fn packed(size: (u32, u32), space: &str, pixels: Vec<u8>) -> Result<Stream, PdfError> {
    let mut stream = Stream::new(sheet(size, space), pixels);
    stream.compress()?;
    Ok(stream)
}

fn picture(document: &mut Document, bytes: &[u8]) -> Result<((u32, u32), ObjectId), PdfError> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    if reader.format() == Some(ImageFormat::Jpeg) {
        if let Some((size, stream)) = kept_jpeg(bytes) {
            return Ok((size, document.add_object(stream)));
        }
    }
    let pixels = reader.decode().map_err(|_| PdfError::BadImage)?.into_rgba8();
    let size = pixels.dimensions();
    let colors = pixels.pixels().flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
    let mut stream = packed(size, "DeviceRGB", colors)?;
    if pixels.pixels().any(|pixel| pixel[3] < u8::MAX) {
        let mask = packed(size, "DeviceGray", pixels.pixels().map(|pixel| pixel[3]).collect())?;
        let mask = document.add_object(mask);
        stream.dict.set("SMask", mask);
    }
    Ok((size, document.add_object(stream)))
}

pub fn insert_image(file: &[u8], image: &[u8], after: usize) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let beside = page_at(&page_ids(&document), after)?;
    let paper = seen_size(&document, beside);
    let (size, picture) = picture(&mut document, image)?;
    let (wide, high) = (size.0 as f32, size.1 as f32);
    let scale = ((paper.0 - 2.0 * MARGIN) / wide).min((paper.1 - 2.0 * MARGIN) / high).min(1.0);
    let (width, height) = (wide * scale, high * scale);
    let page = insert_page(&mut document, beside, empty_page(paper))?;
    let name = own_resource(&mut document, page, "XObject", "OfficeImage", picture)?;
    let (x, y) = ((paper.0 - width) / 2.0, (paper.1 - height) / 2.0);
    draw_over(&mut document, page, format!("q {width:.3} 0 0 {height:.3} {x:.3} {y:.3} cm /{name} Do Q\n"))?;
    save(document)
}
