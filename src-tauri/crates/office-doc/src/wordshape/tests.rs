use crate::page_tests::{sheet, DOT};
use crate::tests::{place, shape, undone};
use crate::view_tests::{dark, Screen, TEXT_X, TEXT_Y};
use crate::*;
use office_paint::{Fonts, Mark, Rect, Surface, Tape};
use serde_json::{json, Value};

const PX: i64 = 9525;
const RED: [u8; 3] = [255, 0, 0];
const BLUE: [u8; 3] = [0, 0, 255];

fn node(name: &str, attrs: Value, children: Vec<Value>) -> Value {
    json!({"name": name, "attrs": attrs, "children": children, "text": ""})
}

fn frame(prefix: &str, [x, y, width, height]: [i64; 4], own: Value) -> Value {
    let mut parts = vec![node("a:off", json!({"x": (x * PX).to_string(), "y": (y * PX).to_string()}), vec![]), node("a:ext", json!({"cx": (width * PX).to_string(), "cy": (height * PX).to_string()}), vec![])];
    if prefix == "group" {
        parts.push(node("a:chOff", json!({"x": "0", "y": "0"}), vec![]));
        parts.push(node("a:chExt", json!({"cx": (width * PX).to_string(), "cy": (height * PX).to_string()}), vec![]));
    }
    node("a:xfrm", own, parts)
}

fn filled(color: &str) -> Value {
    node("a:solidFill", json!({}), vec![node("a:srgbClr", json!({"val": color}), vec![])])
}

fn figure(preset: &str, area: [i64; 4], (color, member): (&str, &str)) -> Value {
    let geometry = node("a:prstGeom", json!({"prst": preset}), vec![]);
    let properties = node("wps:spPr", json!({}), vec![frame("", area, json!({})), geometry, filled(color)]);
    node("wsp", json!({"member": member}), vec![properties, node("wps:bodyPr", json!({"anchor": "ctr"}), vec![])])
}

fn stored(size: (i64, i64), tree: Value, place: Value) -> String {
    json!({"width": size.0, "height": size.1, "tree": tree, "place": place, "name": "Hình", "alt": ""}).to_string()
}

fn para(words: &str) -> Value {
    json!({"type": "paragraph", "content": [{"type": "text", "text": words}]})
}

fn boxed(shape: String, words: &str) -> Value {
    json!({"type": "textBox", "attrs": {"wordShape": shape, "kept": 1}, "content": [para(words)]})
}

fn single(preset: &str, place: Value) -> Value {
    boxed(stored((200, 100), figure(preset, [0, 0, 200, 100], ("FF0000", "1")), place), "trong")
}

fn member_area(member: usize, [left, top, width, height]: [i64; 4]) -> String {
    json!({"member": member, "left": left, "top": top, "width": width, "height": height, "angle": 0, "padding": [4, 8, 4, 8], "anchor": "t", "grows": false, "color": "#000000"}).to_string()
}

fn group(children: Vec<Value>, place: Value) -> Value {
    let properties = node("wpg:grpSpPr", json!({}), vec![frame("group", [0, 0, 300, 100], json!({}))]);
    let tree = node("wgp", json!({}), [vec![node("cNvGrpSpPr", json!({}), vec![]), properties], children].concat());
    let boxes = vec![boxed(member_area(1, [0, 0, 100, 100]), "một"), boxed(member_area(2, [200, 0, 100, 100]), "hai")];
    json!({"type": "shapeGroup", "attrs": {"wordShape": stored((300, 100), tree, place)}, "content": boxes})
}

fn painted(content: Value) -> (Document, Screen) {
    let document = sheet(content, json!({}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    (document, screen)
}

fn missing(content: Value) -> Vec<Missing> {
    let file = json!({"kind": "doc", "json": {"type": "doc", "content": [content]}});
    match Document::open(file.to_string().as_bytes()).unwrap() {
        Opened::Ready(_) => Vec::new(),
        Opened::NeedsFullEditor(missing) => missing,
    }
}

#[test]
fn a_word_shape_is_drawn_edited_and_kept() {
    let (mut document, screen) = painted(json!([para("trước"), single("ellipse", json!({"attach": "", "align": "center"})), para("sau")]));
    let bytes = document.bytes().unwrap();
    let middle = Rect::new(TEXT_X + 201.0, TEXT_Y, 200.0, 160.0);
    let red = screen.count(middle, |pixel| pixel == RED) as f32;
    assert!((13_500.0..15_800.0).contains(&red), "{red}");
    assert!(screen.count(middle, dark) > 20);
    place(&mut document, &[1, 0], 0);
    document.type_text("chữ ");
    assert_eq!(shape(&document), "paragraph:trước textBox[paragraph:chữ trong] paragraph:sau");
    assert!(String::from_utf8(document.bytes().unwrap()).unwrap().contains("ellipse"));
    undone(&mut document, &bytes);
}

#[test]
fn an_emptied_shape_stays_and_can_be_removed() {
    let (mut document, _) = painted(json!([para("a"), {"type": "textBox", "attrs": {"wordShape": stored((80, 40), figure("rect", [0, 0, 80, 40], ("FF0000", "1")), json!({}))}, "content": [{"type": "paragraph"}]}]));
    let bytes = document.bytes().unwrap();
    place(&mut document, &[1, 0], 0);
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:a textBox[paragraph:]");
    document.remove_shape();
    assert_eq!(shape(&document), "paragraph:a");
    undone(&mut document, &bytes);
}

#[test]
fn text_passes_a_shape_as_its_wrap_says() {
    let words = "Đoạn văn dài để chữ phải xuống dòng nhiều lần. ".repeat(14);
    for (wrap, x, beside) in [("square", 0.0, true), ("front", 0.0, false), ("behind", 0.0, false)] {
        let (_, screen) = painted(json!([single("rect", json!({"wrap": wrap, "offsetX": 0, "offsetY": 0})), para(&words)]));
        let area = Rect::new(TEXT_X + x, TEXT_Y, 200.0, 95.0);
        assert!(screen.count(area, |pixel| pixel == RED) > 10_000, "{wrap}");
        assert!(screen.count(Rect::new(TEXT_X + 215.0, TEXT_Y, 300.0, 90.0), dark) > 300, "{wrap}");
        let inside = screen.count(area, dark);
        assert_eq!(inside > 600, wrap == "behind", "{wrap} {inside}");
        let under = screen.count(Rect::new(TEXT_X, TEXT_Y + 130.0, 190.0, 30.0), dark);
        assert!(beside || under > 40, "{wrap} {under}");
    }
}

#[test]
fn a_floating_shape_is_moved_and_put_back() {
    let (mut document, _) = painted(json!([single("rect", json!({"wrap": "front", "offsetX": 5, "offsetY": 6, "anchor": "x"})), para("a")]));
    let bytes = document.bytes().unwrap();
    place(&mut document, &[0, 0], 0);
    assert_eq!(document.shape_place(), Some((5, 6)));
    document.move_shape((150, 40));
    assert_eq!(document.shape_place(), Some((150, 40)));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert_eq!(screen.pixel(TEXT_X + 160.0, TEXT_Y + 50.0), RED);
    assert_eq!(screen.pixel(TEXT_X + 20.0, TEXT_Y + 60.0), [255; 3]);
    undone(&mut document, &bytes);
}

#[test]
fn a_group_shows_every_member_and_its_text() {
    let members = vec![figure("rect", [0, 0, 100, 100], ("FF0000", "1")), figure("rect", [200, 0, 100, 100], ("0000FF", "2"))];
    let (mut document, mut screen) = painted(json!([group(members, json!({})), para("sau")]));
    let bytes = document.bytes().unwrap();
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 100.0, 110.0), |pixel| pixel == RED) > 8000);
    assert!(screen.count(Rect::new(TEXT_X + 200.0, TEXT_Y, 100.0, 110.0), |pixel| pixel == BLUE) > 8000);
    assert_eq!(screen.count(Rect::new(TEXT_X + 101.0, TEXT_Y, 98.0, 110.0), |pixel| pixel != [255; 3]), 0);
    let hit = screen.view.hit(&document, &mut screen.fonts, TEXT_X + 220.0, TEXT_Y + 20.0);
    assert!(matches!(hit, Hit::Text(position) if position.path == [0, 1, 0]));
    place(&mut document, &[0, 1, 0], 3);
    document.type_text("!");
    assert_eq!(shape(&document), "shapeGroup[textBox[paragraph:một] textBox[paragraph:hai!]] paragraph:sau");
    document.enter();
    undone(&mut document, &bytes);
    place(&mut document, &[0, 0, 0], 0);
    document.remove_shape();
    assert_eq!(shape(&document), "paragraph:sau");
}

#[test]
fn a_shape_grows_with_its_text() {
    let mut tree = figure("rect", [0, 0, 200, 40], ("FF0000", "1"));
    tree["children"][1]["children"] = json!([node("a:spAutoFit", json!({}), vec![])]);
    let words = "chữ dài ".repeat(30);
    let (_, screen) = painted(json!([boxed(stored((200, 40), tree, json!({})), &words)]));
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y + 100.0, 200.0, 40.0), |pixel| pixel == RED) > 4000);
}

#[test]
fn turned_text_is_drawn_and_edited() {
    let mut tree = figure("rect", [0, 0, 60, 200], ("FF0000", "1"));
    tree["children"][1]["attrs"] = json!({"vert": "vert270"});
    let (mut document, mut screen) = painted(json!([boxed(stored((60, 200), tree, json!({})), "chữ đứng")]));
    let bytes = document.bytes().unwrap();
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 60.0, 208.0), dark) > 40);
    place(&mut document, &[0, 0], 0);
    let caret = screen.caret(&document);
    assert!(caret.width > caret.height && caret.x >= TEXT_X && caret.x < TEXT_X + 60.0, "{caret:?}");
    document.type_text("a");
    undone(&mut document, &bytes);
}

#[test]
fn pictures_gradients_lines_and_heads_are_drawn() {
    let photo = node("pic", json!({}), vec![node("pic:blipFill", json!({}), vec![node("a:blip", json!({"r:embed": DOT}), vec![])]), node("pic:spPr", json!({}), vec![frame("", [120, 20, 60, 60], json!({"rot": "2700000"}))])]);
    let (_, screen) = painted(json!([group(vec![photo], json!({}))]));
    assert!(screen.count(Rect::new(TEXT_X + 110.0, TEXT_Y, 80.0, 104.0), |pixel| pixel != [255; 3]) > 3000);
    let stop = |at: &str, color: &str| node("a:gs", json!({"pos": at}), vec![node("a:srgbClr", json!({"val": color}), vec![])]);
    let gradient = node("a:gradFill", json!({}), vec![node("a:gsLst", json!({}), vec![stop("0", "FF0000"), stop("100000", "0000FF")]), node("a:lin", json!({"ang": "0"}), vec![])]);
    let mut tree = figure("rect", [0, 0, 200, 100], ("000000", "0"));
    tree["children"][0]["children"][2] = gradient;
    let (_, screen) = painted(json!([boxed(stored((200, 100), tree, json!({})), " ")]));
    let (left, right) = (screen.pixel(TEXT_X + 4.0, TEXT_Y + 90.0), screen.pixel(TEXT_X + 195.0, TEXT_Y + 90.0));
    assert!(left[0] > 200 && left[2] < 60 && right[2] > 200 && right[0] < 60, "{left:?} {right:?}");
    let line = |ends: Vec<Value>| {
        let mut tree = figure("straightConnector1", [0, 0, 200, 40], ("000000", "0"));
        tree["children"][0]["children"][2] = node("a:ln", json!({"w": "25400"}), [vec![filled("0000FF")], ends].concat());
        painted(json!([boxed(stored((200, 40), tree, json!({})), " ")])).1.count(Rect::new(TEXT_X, TEXT_Y, 210.0, 60.0), |pixel| pixel[2] > 200 && pixel[0] < 100)
    };
    let (plain, headed) = (line(vec![]), line(vec![node("a:tailEnd", json!({"type": "triangle"}), vec![])]));
    assert!(plain > 200 && headed > plain + 15, "{plain} {headed}");
}

#[test]
fn shapes_are_printed_and_written_as_text() {
    let members = vec![figure("star5", [0, 0, 100, 100], ("FF0000", "1"))];
    let document = sheet(json!([single("ellipse", json!({"wrap": "behind"})), group(members, json!({}))]), json!({}));
    let mut fonts = Fonts::new();
    let mut printout = Printout::new(&document, &mut fonts, "Mẫu", 1.0);
    let size = printout.size();
    let mut tape = Tape::default();
    printout.paint(&mut fonts, &mut Surface::recording(&mut tape, size.0, size.1, 1.0), 0);
    assert!(tape.marks.iter().filter(|mark| matches!(mark, Mark::Picture { .. })).count() >= 2);
    let text = Plain::Text.write(&document, &mut fonts, "Mẫu");
    assert!(["trong", "một", "hai"].iter().all(|word| text.contains(word)), "{text}");
}

#[test]
fn what_cannot_be_drawn_goes_to_the_full_editor() {
    let own = |tree: Value, place: Value| boxed(stored((200, 100), tree, place), "a");
    let plain = || figure("rect", [0, 0, 200, 100], ("FF0000", "1"));
    assert!(missing(own(plain(), json!({}))).is_empty());
    let mut turned = plain();
    turned["children"][0]["children"][0]["attrs"] = json!({"rot": "1800000"});
    let mut linked = plain();
    linked["children"][0]["children"][2] = node("a:blipFill", json!({}), vec![node("a:blip", json!({"r:embed": "https://example.com/a.png"}), vec![])]);
    let mut deep = plain();
    for _ in 0..60 {
        deep = node("wgp", json!({}), vec![deep]);
    }
    let chart = node("graphicFrame", json!({"object": "chart1"}), vec![]);
    for content in [
        own(figure("noSuchPreset", [0, 0, 200, 100], ("FF0000", "1")), json!({})),
        own(turned, json!({})),
        own(linked, json!({})),
        own(deep, json!({})),
        own(plain(), json!({"row": true})),
        group(vec![chart], json!({})),
        json!({"type": "shapeGroup", "attrs": {"wordShape": "[]"}, "content": [para("a")]}),
        boxed(json!({"width": 1e9, "height": 5, "tree": plain()}).to_string(), "a"),
    ] {
        assert!(missing(content.clone()).contains(&Missing::Shape), "{content}");
    }
}

#[test]
fn odd_numbers_never_panic() {
    for value in ["", "-1", "0", "1e308", "NaN", "99999999999999999999", "x"] {
        for preset in ["rect", "star5", "bentConnector3", "cloudCallout"] {
            let mut tree = figure(preset, [0, 0, 50, 50], ("FF0000", value));
            tree["children"][0]["children"][0]["attrs"] = json!({"rot": value, "flipH": value});
            tree["children"][1]["attrs"] = json!({"lIns": value, "tIns": value, "vert": value});
            let content = json!([boxed(stored((0, 7), tree, json!({"wrap": "square", "offsetX": 1e18})), "a")]);
            let file = json!({"kind": "doc", "json": {"type": "doc", "content": content}});
            if let Opened::Ready(document) = Document::open(file.to_string().as_bytes()).unwrap() {
                Screen::new(&document).paint(&document);
            }
        }
    }
}
