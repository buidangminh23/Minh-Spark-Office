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

#[cfg(test)]
mod tests {
    use super::print_slide;
    use crate::samples::{open, single};
    use crate::{Ink, Painter, Pictures};
    use office_paint::{Color, Fonts, Mark, Surface, Tape};

    const DRAWINGS: [&str; 16] = [
        r##""type":"ink","inkPoints":[10,10,90,90],"inkColor":"#FF0000""##,
        r#""type":"math","latex":"\\frac{a}{b}""#,
        r##""type":"chart","chartType":"bar","chartCategories":["A"],"chartSeries":[{"name":"Một","values":[3],"color":"#FF0000"}]"##,
        r#""type":"smartart","smartArtType":"process","smartArtItems":[{"title":"Một","desc":""}]"#,
        r#""type":"icon","iconName":"star""#,
        r#""type":"code","codeContent":"let a = 1;","codeLang":"rust""#,
        r#""type":"countdown","countdownData":{"duration":300,"remaining":20,"running":false}"#,
        r#""type":"poll","pollData":{"question":"Chọn?","options":[]}"#,
        r#""type":"zoom","zoomSlideId":"s""#,
        r#""type":"cameo","cameoData":{"shape":"circle"}"#,
        r#""type":"audio","audioData":{"url":"","name":"Nhạc"}"#,
        r#""type":"object","objectData":{"name":"a.xlsx","size":2048,"url":""}"#,
        r#""type":"video","videoData":{"url":""}"#,
        r##""type":"3d","model3d":{"type":"cube","rotX":20,"rotY":30,"color":"#FF0000"}"##,
        r#""type":"table","tableData":[["a","b"]]"#,
        r#""type":"text","text":"Chữ đậm","textMarks":[{"start":0,"end":3,"bold":true}]"#,
    ];

    fn printed(document: &crate::Document) -> Tape {
        let (mut tape, mut fonts, mut pictures) = (Tape::default(), Fonts::new(), Pictures::default());
        let surface = &mut Surface::recording(&mut tape, 960.0, 540.0, 2.0);
        print_slide(&mut Painter { document, fonts: &mut fonts, pictures: &mut pictures, surface }, 0).unwrap();
        tape
    }

    #[test]
    fn every_kind_of_object_is_printed() {
        let empty = printed(&open(&single(""))).marks.len();
        for drawing in DRAWINGS {
            for extra in ["", r#","rotation":30,"opacity":0.5"#] {
                let element = format!(r#"{{"id":"a","x":10,"y":10,"width":50,"height":50{extra},{drawing}}}"#);
                assert!(printed(&open(&single(&element))).marks.len() > empty, "{element}");
            }
        }
    }

    #[test]
    fn pen_strokes_are_printed_as_lines() {
        let mut document = open(&single(""));
        let mut ink = Ink::new(Color::rgb(216, 59, 1), 4.0);
        [(100.0, 100.0), (300.0, 200.0)].into_iter().for_each(|point| ink.reach(point, f32::INFINITY));
        document.add_ink(0, &ink).unwrap();
        let tape = printed(&document);
        assert!(tape.marks.iter().any(|mark| matches!(mark, Mark::Stroke { color, stroke, .. } if *color == ink.color && stroke.width == 4.0)));
    }
}
