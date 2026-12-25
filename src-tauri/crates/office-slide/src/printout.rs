use crate::document::{Document, SLIDE_HEIGHT};
use crate::element::Element;
use crate::element_links::{ElementLink, LinkTarget};
use crate::error::SlideError;
use crate::links::{is_safe, links_of};
use crate::paint::Painter;
use crate::scene::{box_of, Scene};
use crate::text::{Page, TextBody};
use office_paint::{Fonts, Rect, Surface};

pub fn slide_size(document: &Document) -> (f32, f32) {
    (document.aspect().width(), SLIDE_HEIGHT)
}

pub fn print_slide(painter: &mut Painter, index: usize) -> Result<(), SlideError> {
    let slide = painter.document.slide(index)?;
    let page = Page { index, width: painter.document.aspect().width(), scale: painter.surface.scale() };
    painter.surface.push_clip(Rect::new(0.0, 0.0, page.width, SLIDE_HEIGHT));
    Scene { document: painter.document, fonts: painter.fonts, pictures: painter.pictures, page, editing: None }.paint(painter.surface, (0.0, 0.0), slide);
    painter.surface.pop_clip();
    for element in slide.stacked().into_iter().filter(|element| element.rotation() == 0.0) {
        link(painter.surface, painter.fonts, element, page);
    }
    Ok(())
}

fn link(surface: &mut Surface, fonts: &mut Fonts, element: &Element, page: Page) {
    let place = box_of(element, page.width);
    if let Some(LinkTarget::Web(address) | LinkTarget::Email(address)) = ElementLink::of(element).map(|link| link.target) {
        return surface.link(place, &address);
    }
    let Some(body) = TextBody::of(element, fonts, page, false) else { return };
    for link in links_of(&element.fields, &body.text) {
        let Some(address) = link.fields.text("url").filter(|url| is_safe(url)) else { continue };
        for spot in body.block.spots(link.range) {
            let spot = body.placed(Rect::new(body.x + spot.x, body.y + spot.y, spot.width, spot.height));
            surface.link(Rect::new(place.x + spot.x, place.y + spot.y, spot.width, spot.height), &address);
        }
    }
}
