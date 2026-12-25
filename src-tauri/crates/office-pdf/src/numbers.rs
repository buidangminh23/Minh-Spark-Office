use crate::tree::{crop_box, draw_over, load, own_resource, page_ids, rotation, save, Frame};
use crate::PdfError;
use lopdf::dictionary;

const SIZE: f32 = 10.0;
const MARGIN: f32 = 24.0;
const DIGIT_WIDTH: f32 = 0.556;
const NARROW_WIDTH: f32 = 0.278;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NumberPlace {
    BottomCenter,
    BottomRight,
    TopRight,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NumberFormat {
    Number,
    OfTotal,
}

fn width_of(text: &str) -> f32 {
    text.chars().map(|letter| if letter.is_ascii_digit() { DIGIT_WIDTH } else { NARROW_WIDTH }).sum::<f32>() * SIZE
}

fn corner(place: NumberPlace, seen: (f32, f32), width: f32) -> (f32, f32) {
    let across = if place == NumberPlace::BottomCenter { (seen.0 - width) / 2.0 } else { seen.0 - MARGIN - width };
    let up = if place == NumberPlace::TopRight { seen.1 - MARGIN - SIZE } else { MARGIN };
    (across, up)
}

pub(crate) fn placement(frame: Frame, rotation: i64, (u, v): (f32, f32)) -> [f32; 6] {
    let Frame { x, y, width, height } = frame;
    match rotation {
        90 => [0.0, 1.0, -1.0, 0.0, x + width - v, y + u],
        180 => [-1.0, 0.0, 0.0, -1.0, x + width - u, y + height - v],
        270 => [0.0, -1.0, 1.0, 0.0, x + v, y + height - u],
        _ => [1.0, 0.0, 0.0, 1.0, x + u, y + v],
    }
}

pub fn number_pages(file: &[u8], place: NumberPlace, format: NumberFormat) -> Result<Vec<u8>, PdfError> {
    let mut document = load(file)?;
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
    let pages = page_ids(&document);
    for (index, page) in pages.iter().enumerate() {
        let text = match format {
            NumberFormat::Number => (index + 1).to_string(),
            NumberFormat::OfTotal => format!("{} / {}", index + 1, pages.len()),
        };
        let (frame, turned) = (crop_box(&document, *page), rotation(&document, *page));
        let [a, b, c, d, e, f] = placement(frame, turned, corner(place, frame.seen(turned), width_of(&text)));
        let name = own_resource(&mut document, *page, "Font", "OfficeNumber", font)?;
        draw_over(&mut document, *page, format!("q BT 0.2 0.2 0.2 rg /{name} {SIZE} Tf {a} {b} {c} {d} {e:.3} {f:.3} Tm ({text}) Tj ET Q\n"))?;
    }
    save(document)
}
