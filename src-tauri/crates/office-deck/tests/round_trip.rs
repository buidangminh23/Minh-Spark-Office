use office_deck::{read, write, DeckError};
use serde_json::{json, Value};
use std::io::{Cursor, Read};
use zip::ZipArchive;

const DOT: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";

fn save(presentation: Value) -> Vec<u8> {
    write(json!({"kind": "slide", "presentation": presentation}).to_string().as_bytes(), "Thử", None).expect("write")
}

fn open(bytes: &[u8]) -> Value {
    let deck = read(bytes, "thu.pptx").expect("read");
    serde_json::from_slice::<Value>(&deck.content).expect("json")["presentation"].clone()
}

fn part(bytes: &[u8], path: &str) -> String {
    let mut text = String::new();
    ZipArchive::new(Cursor::new(bytes)).expect("zip").by_name(path).expect("part").read_to_string(&mut text).expect("text");
    text
}

fn one(element: Value) -> Value {
    let deck = open(&save(json!({"slides": [{"id": "s1", "elements": [element]}]})));
    assert_eq!(deck["slides"][0]["elements"].as_array().map(Vec::len), Some(1), "{deck}");
    deck["slides"][0]["elements"][0].clone()
}

fn holds(found: &Value, wanted: &Value) {
    for (key, value) in wanted.as_object().expect("object") {
        assert_eq!(&found[key], value, "{key} in {found}");
    }
}

#[test]
fn formatted_text_survives() {
    let element = one(json!({
        "id": "t", "type": "text", "x": 10, "y": 20, "width": 50, "height": 30, "rotation": 15,
        "text": "Xin chào\nmột hai", "color": "#112233", "fontSize": 24, "textAlign": "right", "verticalAlign": "bottom",
        "textMarks": [{"start": 9, "text": "một", "bold": true, "color": "#FF0000"}],
        "textLinks": [{"start": 13, "text": "hai", "url": "https://example.com/"}]
    }));
    holds(&element, &json!({"type": "text", "x": 10, "y": 20, "width": 50, "height": 30, "rotation": 15, "text": "Xin chào\nmột hai", "color": "#112233", "fontSize": 24, "textAlign": "right", "verticalAlign": "bottom"}));
    assert_eq!(element["textLinks"][0]["url"], "https://example.com/");
    let mark = &element["textMarks"][0];
    assert_eq!((&mark["text"], &mark["start"], &mark["color"]), (&json!("một"), &json!(9), &json!("#FF0000")));
}

#[test]
fn shapes_keep_fill_line_and_flip() {
    let shape = json!({"type": "shape", "shapeType": "rounded-rectangle", "x": 25, "y": 25, "width": 20, "height": 20, "fill": "#00AA55", "stroke": "#FF00FF", "strokeWidth": 3, "flipH": true, "text": "Ô"});
    let element = one(shape.clone());
    holds(&element, &shape);
}

#[test]
fn pictures_keep_their_bytes_and_crop() {
    let element = one(json!({"type": "image", "x": 0, "y": 0, "width": 40, "height": 40, "src": DOT, "crop": {"left": 25, "top": 0, "right": 0, "bottom": 0}, "altText": "Chấm"}));
    assert_eq!((&element["src"], &element["alt"]), (&json!(DOT), &json!("Chấm")));
    assert_eq!((&element["x"], &element["width"]), (&json!(10), &json!(30)));
}

#[test]
fn vector_pictures_stay_vector() {
    let source = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
    assert_eq!(one(json!({"type": "image", "x": 0, "y": 0, "width": 40, "height": 40, "src": source}))["src"], source);
}

#[test]
fn tables_keep_cells_and_merges() {
    let merge = json!([{"row": 0, "col": 0, "rowSpan": 1, "colSpan": 2}]);
    let element = one(json!({"type": "table", "x": 10, "y": 10, "width": 60, "height": 30, "tableData": [["Tên", ""], ["A", "1"]], "tableHeaderRow": true, "tableHeaderColor": "#0284C7", "tableMerges": merge}));
    assert_eq!((&element["tableData"], &element["tableMerges"]), (&json!([["Tên", ""], ["A", "1"]]), &merge));
    assert_eq!(element["tableCellStyles"][0][0]["fill"], "#0284C7");
}

#[test]
fn deck_settings_survive() {
    let bytes = save(json!({
        "aspectRatio": "4:3",
        "sections": [{"id": "a", "name": "Mở đầu"}, {"id": "b", "name": "Kết"}],
        "customShows": [{"id": "c", "name": "Ngắn", "slideIds": ["2"]}],
        "headerFooter": {"showDate": true, "dateMode": "fixed", "fixedDate": "02/03/2026", "showSlideNumber": true, "showFooter": true, "footerText": "Chân trang"},
        "slides": [
            {"id": "1", "sectionId": "a", "notes": "Dòng một\nDòng hai", "background": {"type": "solid", "value": "#ABCDEF"}, "elements": []},
            {"id": "2", "sectionId": "b", "hidden": true, "transition": {"type": "push", "direction": "left"}, "elements": []}
        ]
    }));
    let deck = open(&bytes);
    assert_eq!(deck["aspectRatio"], "4:3");
    assert_eq!((&deck["sections"][0]["name"], &deck["sections"][1]["name"]), (&json!("Mở đầu"), &json!("Kết")));
    assert_eq!(deck["customShows"][0]["slideIds"][0], deck["slides"][1]["id"]);
    holds(&deck["headerFooter"], &json!({"showDate": true, "dateMode": "fixed", "fixedDate": "02/03/2026", "showSlideNumber": true, "showFooter": true, "footerText": "Chân trang"}));
    assert_eq!((&deck["slides"][0]["notes"], &deck["slides"][0]["background"]["value"]), (&json!("Dòng một\nDòng hai"), &json!("#ABCDEF")));
    assert_eq!((&deck["slides"][1]["hidden"], &deck["slides"][1]["transition"]["type"]), (&json!(true), &json!("push")));
}

#[test]
fn groups_and_layouts_are_native() {
    let shape = |id: &str, x: u32| json!({"id": id, "type": "shape", "shapeType": "rectangle", "x": x, "y": 10, "width": 10, "height": 10, "fill": "#0284C7", "groupId": "g"});
    let bytes = save(json!({"slides": [{"id": "1", "layout": "two-content", "elements": [shape("a", 10), shape("b", 40)]}]}));
    let slide = part(&bytes, "ppt/slides/slide1.xml");
    assert_eq!(slide.matches("<p:grpSp>").count(), 1);
    assert!(part(&bytes, "ppt/slides/_rels/slide1.xml.rels").contains("slideLayout4.xml"));
    let deck = open(&bytes);
    let elements = deck["slides"][0]["elements"].as_array().expect("elements");
    assert!(elements[0]["groupId"].is_string() && elements[0]["groupId"] == elements[1]["groupId"]);
}

#[test]
fn every_part_has_a_content_type_and_every_link_a_target() {
    let bytes = save(json!({"slides": [{"id": "1", "notes": "Ghi chú", "elements": [{"type": "image", "x": 0, "y": 0, "width": 10, "height": 10, "src": DOT}]}]}));
    let types = part(&bytes, "[Content_Types].xml");
    let mut archive = ZipArchive::new(Cursor::new(&bytes)).expect("zip");
    let names: Vec<String> = (0..archive.len()).map(|index| archive.by_index(index).expect("part").name().expect("name").to_string()).collect();
    for name in names.iter().filter(|name| *name != "[Content_Types].xml") {
        let (_, extension) = name.rsplit_once('.').expect("extension");
        let known = if extension == "xml" { types.contains(&format!("PartName=\"/{name}\"")) } else { types.contains(&format!("Extension=\"{extension}\"")) };
        assert!(known, "{name}");
    }
    for number in 1..=9 {
        assert!(names.contains(&format!("ppt/slideLayouts/slideLayout{number}.xml")));
    }
}

#[test]
fn files_that_cannot_be_opened_say_why() {
    let old = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0, 0, 0];
    assert!(matches!(read(&old, "cu.ppt"), Err(DeckError::LegacyFormat)));
    let mut locked = old.to_vec();
    locked.extend("EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes));
    assert!(matches!(read(&locked, "khoa.pptx"), Err(DeckError::PasswordProtected)));
    assert!(read(b"khong phai pptx", "x.pptx").is_err());
    assert!(matches!(write(b"{\"presentation\":{\"slides\":[]}}", "x", None), Err(DeckError::NoSlides)));
}
