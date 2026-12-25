use crate::page_tests::sheet;
use crate::tests::{place, undone};
use crate::view_tests::{dark, Screen, TEXT_X, TEXT_Y};
use crate::*;
use office_paint::Rect;
use serde_json::{json, Value};

const DRAWING: &str = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22100%22%20height%3D%22100%22%3E%3Crect%20width%3D%2250%22%20height%3D%22100%22%20fill%3D%22%23ff0000%22%2F%3E%3Crect%20x%3D%2250%22%20width%3D%2250%22%20height%3D%22100%22%20fill%3D%22%230000ff%22%2F%3E%3C%2Fsvg%3E";
const RED: [u8; 3] = [255, 0, 0];
const BLUE: [u8; 3] = [0, 0, 255];

fn words() -> String {
    "Chữ chạy bên cạnh hình rồi xuống dưới. ".repeat(24)
}

fn drawn(attrs: Value, page: Value) -> (Document, Screen) {
    let mut attrs = attrs;
    attrs["src"] = DRAWING.into();
    let document = sheet(json!([{"type": "paragraph", "content": [{"type": "image", "attrs": attrs}, {"type": "text", "text": words()}]}]), page);
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    (document, screen)
}

fn near(pixel: [u8; 3], wanted: [u8; 3]) -> bool {
    pixel.iter().zip(wanted).all(|(own, wanted)| own.abs_diff(wanted) < 12)
}

#[test]
fn text_runs_beside_a_picture_at_either_side() {
    for (attrs, picture, text) in [
        (json!({"align": "left"}), 0.0, 130.0),
        (json!({"align": "right"}), 502.0, 0.0),
        (json!({"wrap": "square", "align": "left", "offsetX": 40, "offsetY": 10}), 40.0, 160.0),
        (json!({"wrap": "tight", "align": "right"}), 502.0, 0.0),
    ] {
        let (_, screen) = drawn(attrs.clone(), json!({}));
        assert!(near(screen.pixel(TEXT_X + picture + 20.0, TEXT_Y + 50.0), RED), "{attrs}");
        assert!(near(screen.pixel(TEXT_X + picture + 80.0, TEXT_Y + 50.0), BLUE), "{attrs}");
        assert!(screen.count(Rect::new(TEXT_X + text, TEXT_Y, 400.0, 90.0), dark) > 300, "{attrs}");
        assert!(screen.count(Rect::new(TEXT_X + picture, TEXT_Y + 126.0, 100.0, 40.0), dark) > 40, "{attrs}");
    }
}

#[test]
fn pictures_lie_over_and_under_the_text() {
    let (document, mut screen) = drawn(json!({"wrap": "front", "offsetX": 60, "offsetY": 10}), json!({}));
    let area = Rect::new(TEXT_X + 60.0, TEXT_Y + 10.0, 50.0, 100.0);
    assert_eq!(screen.count(area, |pixel| pixel == RED), 5000);
    let mut document = document;
    screen.view.press(&mut document, &mut screen.fonts, (TEXT_X + 80.0, TEXT_Y + 40.0), 1, false);
    assert_eq!((document.selection().anchor.offset, document.selection().head.offset), (0, 3));
    let (_, screen) = drawn(json!({"wrap": "behind", "offsetX": 60, "offsetY": 10}), json!({}));
    let red = screen.count(area, |pixel| pixel == RED);
    assert!((2500..4900).contains(&red), "{red}");
    let (_, screen) = drawn(json!({"hidden": true}), json!({}));
    assert_eq!(screen.count(Rect::new(TEXT_X, TEXT_Y, 600.0, 200.0), |pixel| pixel == RED), 0);
}

#[test]
fn a_picture_above_and_below_keeps_its_own_line() {
    let (_, screen) = drawn(json!({"wrap": "topBottom", "align": "right"}), json!({}));
    assert!(near(screen.pixel(TEXT_X + 520.0, TEXT_Y + 50.0), RED));
    assert_eq!(screen.count(Rect::new(TEXT_X, TEXT_Y, 480.0, 112.0), dark), 0);
}

#[test]
fn pictures_are_turned_and_flipped() {
    let at = |screen: &Screen, x: f32, y: f32| screen.pixel(TEXT_X + x, TEXT_Y + 4.0 + y);
    let (_, screen) = drawn(json!({"flipH": true}), json!({}));
    assert!(near(at(&screen, 20.0, 50.0), BLUE) && near(at(&screen, 80.0, 50.0), RED));
    let (_, screen) = drawn(json!({"rotate": 90}), json!({}));
    assert!(near(at(&screen, 50.0, 20.0), RED) && near(at(&screen, 50.0, 80.0), BLUE));
}

#[test]
fn every_frame_and_effect_leaves_its_mark() {
    let look = |attrs: Value, page: Value| {
        let (_, screen) = drawn(attrs, page);
        let area = Rect::new(TEXT_X - 30.0, TEXT_Y - 30.0, 200.0, 300.0);
        (area.y as u32..area.bottom() as u32).flat_map(|y| (area.x as u32..area.right() as u32).map(move |x| (x, y))).map(|(x, y)| screen.pixel(x as f32, y as f32)).collect::<Vec<_>>()
    };
    let mut seen = vec![look(json!({}), json!({}))];
    for frame in ["thin", "thick", "shadow", "rounded", "circle", "polaroid", "soft-shadow", "reflection", "bevel", "tilt-left", "tilt-right"] {
        let pixels = look(json!({"frame": frame}), json!({}));
        assert!(!seen.contains(&pixels), "{frame}");
        seen.push(pixels);
    }
    for effect in ["subtle", "shadow", "glow", "bevel", "reflection", "soft"] {
        let pixels = look(json!({}), json!({"effect": effect}));
        assert!(!seen.contains(&pixels), "{effect}");
        seen.push(pixels);
    }
}

#[test]
fn a_dressed_picture_keeps_everything_through_an_edit() {
    let (document, _) = drawn(json!({"wrap": "square", "align": "left", "frame": "polaroid", "rotate": 15, "meta": "{\"kind\":\"chart\"}", "groupItems": [{"src": "x"}], "zIndex": 3}), json!({}));
    let before = document.bytes().unwrap();
    let mut document = document;
    place(&mut document, &[0], 3);
    document.type_text("Mới ");
    let saved = String::from_utf8(document.bytes().unwrap()).unwrap();
    assert!(saved.contains(r#""groupItems":[{"src":"x"}]"#) && saved.contains(r#""zIndex":3"#));
    assert!(matches!(Document::open(saved.as_bytes()).unwrap(), Opened::Ready(_)));
    undone(&mut document, &before);
    let far = json!({"kind": "doc", "json": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "image", "attrs": {"src": "https://example.com/a.png"}}]}]}});
    assert!(matches!(Document::open(far.to_string().as_bytes()).unwrap(), Opened::NeedsFullEditor(missing) if missing == [Missing::LinkedImage]));
}

#[test]
fn a_picture_can_hang_from_the_column() {
    let (_, screen) = drawn(json!({"wrap": "front", "position": "column", "offsetX": 60, "offsetY": 10}), json!({}));
    assert!(near(screen.pixel(TEXT_X + 80.0, TEXT_Y + 40.0), RED));
    assert!(near(screen.pixel(TEXT_X + 140.0, TEXT_Y + 40.0), BLUE));
    assert!(!near(screen.pixel(TEXT_X + 50.0, TEXT_Y + 40.0), RED));
}

fn pair(first: Value, second: Value) -> (Document, Screen) {
    let image = |mut attrs: Value| {
        attrs["src"] = DRAWING.into();
        json!({"type": "image", "attrs": attrs})
    };
    let document = sheet(json!([{"type": "paragraph", "content": [image(first), image(second), {"type": "text", "text": words()}]}]), json!({}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    (document, screen)
}

#[test]
fn the_higher_picture_is_painted_last_and_picked_first() {
    let at = (TEXT_X + 70.0, TEXT_Y + 50.0);
    for (depths, top) in [((0, 0), 1), ((3, 1), 0), ((-1, -2), 0)] {
        let (mut document, mut screen) = pair(json!({"wrap": "front", "offsetX": 60, "zIndex": depths.0}), json!({"wrap": "front", "zIndex": depths.1}));
        assert!(near(screen.pixel(at.0, at.1), if top == 0 { RED } else { BLUE }), "{depths:?}");
        screen.view.press(&mut document, &mut screen.fonts, at, 1, false);
        assert_eq!(document.selection().ordered().0.offset, top * 3, "{depths:?}");
    }
}

#[test]
fn a_picture_settles_where_it_is_asked_to() {
    let (mut document, mut screen) = drawn(json!({}), json!({}));
    let changes = |value: Value| value.as_object().cloned().unwrap();
    document.pick_picture(&document.all_pictures()[0]);
    let before = screen.view.picked_area(&document).unwrap();
    screen.view.lay_picture(&mut document, &mut screen.fonts, (&changes(json!({"wrap": "front", "align": "inline"})), Target::default()));
    screen.paint(&document);
    let after = screen.view.picked_area(&document).unwrap();
    assert!((before.x - after.x).abs() < 1.0 && (before.y - after.y).abs() < 1.0, "{before:?} {after:?}");
    screen.view.lay_picture(&mut document, &mut screen.fonts, (&changes(json!({})), Target { across: Some(Rest::End), down: Some(Rest::Middle) }));
    screen.paint(&document);
    let placed = screen.view.picked_area(&document).unwrap();
    assert!((placed.right() - TEXT_X - 602.0).abs() < 3.0 && placed.y > 400.0, "{placed:?}");
    assert_eq!(screen.view.grip_at(&document, (placed.right(), placed.bottom())), Some(Grip::Right));
    assert_eq!(screen.view.pulled(placed, Grip::Left, -50.0).width, 150.0);
    assert!(document.undo() && document.undo() && !document.undo());
}

#[test]
fn pictures_are_grouped_and_split_again() {
    let (mut document, mut screen) = pair(json!({"alt": "A"}), json!({"alt": "B"}));
    let before = document.bytes().unwrap();
    document.select_all();
    let found = document.pictures_in_selection();
    let (source, width) = screen.view.grouped(&document, &mut screen.fonts, &found).unwrap();
    document.group_pictures(&found, (&source, width));
    let group = document.picked_picture().unwrap();
    assert!((100.0..104.0).contains(&width), "{width}");
    assert!(group.attrs.raw("groupItems").unwrap().contains("\"B\""));
    assert_eq!((document.all_pictures().len(), document.ungroup_picture()), (1, 2));
    let names: Vec<_> = document.all_pictures().iter().map(|found| found.picture.attrs.text("alt").unwrap()).collect();
    assert_eq!(names, ["A", "B"]);
    undone(&mut document, &before);
}
