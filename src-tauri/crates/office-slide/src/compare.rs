use crate::document::Document;
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::gestures::turned;
use crate::paint::{paint_slide, Painter};
use crate::scene::box_of;
use office_paint::tiny_skia::Transform;
use office_paint::{Bitmap, Color, Rect, Surface};
use std::sync::Arc;

const COMPARED: [&str; 17] = ["x", "y", "width", "height", "rotation", "text", "src", "fill", "color", "fontSize", "hidden", "zIndex", "tableData", "tableMerges", "chartSeries", "textMarks", "textParagraphs"];
const EDGE_WIDTH: f32 = 2.0;
const HALF: f32 = 0.5;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Compared {
    pub before: Option<usize>,
    pub changed: Vec<ElementId>,
    pub removed: Vec<ElementId>,
}

fn written<'a>(fields: &'a Fields, key: &str) -> Option<&'a str> {
    fields.raw(key).map(|raw| raw.get()).filter(|raw| *raw != "null")
}

fn is_same(one: &Fields, two: &Fields, key: &str) -> bool {
    let (first, second) = (written(one, key), written(two, key));
    first == second || one.number(key).is_some_and(|number| two.number(key) == Some(number))
}

fn has_changed(element: &Element, before: Option<&Arc<Element>>) -> bool {
    before.is_none_or(|before| COMPARED.iter().any(|key| !is_same(&element.fields, &before.fields, key)))
}

impl Document {
    pub fn compared(&self, before: &Document, slide: usize) -> Result<Compared, SlideError> {
        let now = self.slide(slide)?;
        let place = self.slide_id(slide).and_then(|id| before.slide_with(&id));
        let old = place.map(|place| before.slide(place)).transpose()?;
        let twin = |element: &Arc<Element>| old.and_then(|old| old.element(&element.id).ok());
        let changed = now.elements.iter().filter(|element| has_changed(element, twin(element))).map(|element| element.id.clone()).collect();
        let removed = old.iter().flat_map(|old| &old.elements).filter(|element| now.index_of(&element.id).is_none()).map(|element| element.id.clone()).collect();
        Ok(Compared { before: place, changed, removed })
    }
}

fn outline(surface: &mut Surface, element: &Element, (width, area): (f32, Rect), color: Color) {
    let zoom = area.width / width;
    let place = box_of(element, width);
    let center = (place.x + place.width / 2.0, place.y + place.height / 2.0);
    let corners = [(place.x, place.y), (place.right(), place.y), (place.right(), place.bottom()), (place.x, place.bottom())];
    let corners = corners.map(|corner| turned(corner, center, element.rotation() as f32)).map(|(x, y)| (area.x + x * zoom, area.y + y * zoom));
    for (index, from) in corners.iter().enumerate() {
        surface.line(*from, corners[(index + 1) % corners.len()], EDGE_WIDTH, color);
    }
}

pub fn paint_marked(painter: &mut Painter, index: usize, area: Rect, (marked, color): (&[ElementId], Color)) -> Result<(), SlideError> {
    paint_slide(painter, index, area)?;
    outline_marked(painter, index, area, (marked, color))
}

fn outline_marked(painter: &mut Painter, index: usize, area: Rect, (marked, color): (&[ElementId], Color)) -> Result<(), SlideError> {
    let width = painter.document.aspect().width();
    for element in painter.document.slide(index)?.elements.iter().filter(|element| marked.contains(&element.id)) {
        outline(painter.surface, element, (width, area), color);
    }
    Ok(())
}

pub fn paint_overlaid(painter: &mut Painter, index: usize, area: Rect, (before, inks): (&Document, (Color, Color))) -> Result<(), SlideError> {
    let compared = painter.document.compared(before, index)?;
    paint_slide(painter, index, area)?;
    if let Some(place) = compared.before {
        let scale = painter.surface.scale();
        let mut old = Bitmap::new((area.width * scale).round().max(1.0) as u32, (area.height * scale).round().max(1.0) as u32);
        paint_slide(&mut Painter { document: before, fonts: painter.fonts, pictures: painter.pictures, surface: &mut old.surface(scale) }, place, Rect::new(0.0, 0.0, area.width, area.height))?;
        painter.surface.image(&old, area, Transform::identity(), HALF);
        let gone = [compared.changed.as_slice(), compared.removed.as_slice()].concat();
        outline_marked(&mut Painter { document: before, fonts: painter.fonts, pictures: painter.pictures, surface: painter.surface }, place, area, (&gone, inks.0))?;
    }
    outline_marked(painter, index, area, (&compared.changed, inks.1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::elements::ElementChange;
    use crate::paint_tests::Shot;
    use crate::pictures::Pictures;
    use crate::samples::{ids, open, single};
    use office_paint::Fonts;

    const RED: Color = Color::rgb(239, 68, 68);
    const GREEN: Color = Color::rgb(34, 197, 94);
    const SIZE: (u32, u32) = (480, 270);

    fn boxed(id: &str, x: u32) -> String {
        format!(r##"{{"id":"{id}","type":"shape","shapeType":"rectangle","x":{x},"y":40,"width":10,"height":20,"fill":"#0000FF","stroke":"transparent"}}"##)
    }

    fn painted(document: &Document, draw: impl FnOnce(&mut Painter, Rect) -> Result<(), SlideError>) -> Shot {
        let mut pixels = vec![0; (SIZE.0 * SIZE.1 * 4) as usize];
        let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
        let mut surface = Surface::new(&mut pixels, SIZE.0, SIZE.1, 1.0);
        draw(&mut Painter { document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut surface }, Rect::new(0.0, 0.0, SIZE.0 as f32, SIZE.1 as f32)).unwrap();
        Shot { pixels, width: SIZE.0 as usize }
    }

    #[test]
    fn a_deck_is_compared_with_how_it_was_opened() {
        let mut document = open(&single(&[boxed("a", 10), boxed("b", 40), boxed("c", 70)].join(",")));
        assert!(document.as_opened().is_none());
        document.change(0, &ids(&["a"]), &ElementChange::Rotation(30.0)).unwrap();
        document.delete(0, &ids(&["b"])).unwrap();
        let shape = document.add_shape(0, "rectangle").unwrap();
        let before = document.as_opened().unwrap();
        assert_eq!(document.compared(&before, 0).unwrap(), Compared { before: Some(0), changed: vec!["a".into(), shape], removed: ids(&["b"]) });
        let copy = document.duplicate_slide(0).unwrap();
        assert_eq!(document.compared(&before, copy).unwrap().before, None);
        while document.can_undo() {
            document.undo();
        }
        assert!(document.as_opened().is_none());
    }

    #[test]
    fn numbers_written_differently_are_the_same() {
        let old = open(&single(&boxed("a", 10)));
        let new = open(&single(&boxed("a", 10).replace("\"x\":10", "\"x\":10.0,\"rotation\":null")));
        assert_eq!(new.compared(&old, 0).unwrap().changed, ids(&[]));
    }

    #[test]
    fn marked_and_overlaid_slides_show_both_places() {
        let old = open(&single(&boxed("a", 10)));
        let new = open(&single(&boxed("a", 60)));
        let marked = painted(&new, |painter, area| paint_marked(painter, 0, area, (&ids(&["a"]), GREEN)));
        assert_eq!(marked.at(312, 108), [34, 197, 94]);
        assert_eq!(marked.at(72, 135), [255, 255, 255]);
        let both = painted(&new, |painter, area| paint_overlaid(painter, 0, area, (&old, (RED, GREEN))));
        assert_eq!((both.at(72, 108), both.at(312, 108)), ([239, 68, 68], [34, 197, 94]));
        let half = both.at(72, 135);
        assert!(half[2] > 250 && (100..156).contains(&half[0]), "{half:?}");
    }
}
