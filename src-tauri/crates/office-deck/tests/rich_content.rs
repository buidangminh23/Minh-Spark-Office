mod common;

use common::{one, open, part, save};
use serde_json::{json, Value};

const SOUND: &str = "data:audio/mpeg;base64,SUQzBAAAAAA=";
const FILM: &str = "data:video/mp4;base64,AAAAGGZ0eXBtcDQy";

fn picks(found: &Value, names: &[&str]) -> Value {
    names.iter().map(|name| ((*name).to_owned(), found[*name].clone())).collect::<serde_json::Map<_, _>>().into()
}

fn chart(fields: Value) -> Value {
    let mut element = json!({"id": "c", "type": "chart", "x": 10, "y": 10, "width": 60, "height": 60, "chartCategories": ["Quý 1", "Quý 2"]});
    element.as_object_mut().expect("object").extend(fields.as_object().expect("object").clone());
    element
}

#[test]
fn a_chart_is_native_and_carries_its_workbook() {
    let series = json!([{"name": "Thu", "values": [3, 1.5], "color": "#FF0000"}, {"name": "Chi", "values": [2, 4], "color": "#0000FF"}]);
    let source = chart(json!({"chartType": "bar", "chartTitle": "A & B", "chartGrouping": "stacked", "chartGapWidth": 80, "chartSeries": series, "chartXAxis": {"title": "Tiền", "min": 0, "max": 10, "majorUnit": 2}}));
    let bytes = save(json!({"slides": [{"id": "s", "elements": [source.clone()]}]}));
    let element = &open(&bytes)["slides"][0]["elements"][0];
    let names = ["chartType", "chartTitle", "chartGrouping", "chartGapWidth", "chartCategories"];
    assert_eq!(picks(element, &names), picks(&source, &names));
    for (index, name) in ["Thu", "Chi"].iter().enumerate() {
        assert_eq!((&element["chartSeries"][index]["name"], &element["chartSeries"][index]["values"], &element["chartSeries"][index]["color"]), (&json!(name), &series[index]["values"], &series[index]["color"]));
    }
    for (name, value) in source["chartXAxis"].as_object().expect("axis") {
        assert_eq!(&element["chartXAxis"][name], value, "{name}");
    }
    let book = common::bytes(&bytes, "ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx");
    let sheet = part(&book, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<t>Quý 2</t>") && sheet.contains("<c r=\"B3\"><v>1.5</v></c>"), "{sheet}");
}

#[test]
fn combined_scatter_and_round_charts_survive() {
    let mixed = one(chart(json!({"chartType": "column", "chartSeries": [{"name": "A", "values": [1, 2], "color": "#112233"}, {"name": "B", "values": [30, 10], "color": "#445566", "plotType": "line", "secondaryAxis": true}]})));
    assert_eq!((&mixed["chartSeries"][1]["plotType"], &mixed["chartSeries"][1]["secondaryAxis"]), (&json!("line"), &json!(true)));
    let dots = one(chart(json!({"chartType": "scatter", "chartCategories": [], "chartSeries": [{"name": "A", "values": [2, 6], "xValues": [0.5, 9], "color": "#112233", "markerSize": 8, "showLine": false}]})));
    assert_eq!((&dots["chartType"], &dots["chartSeries"][0]["xValues"], &dots["chartSeries"][0]["markerSize"]), (&json!("scatter"), &json!([0.5, 9]), &json!(8)));
    let bubbles = one(chart(json!({"chartType": "scatter", "chartCategories": [], "chartSeries": [{"name": "A", "values": [2, 6], "xValues": [1, 9], "bubbleSizes": [4, 5], "color": "#112233"}]})));
    assert_eq!(bubbles["chartSeries"][0]["bubbleSizes"], json!([4, 5]));
    let ring = one(chart(json!({"chartType": "doughnut", "chartSeries": [{"name": "A", "values": [2, 6], "color": "#112233"}]})));
    assert_eq!((&ring["chartType"], &ring["chartSeries"][0]["values"]), (&json!("doughnut"), &json!([2, 6])));
}

fn boxed(id: &str, extra: Value) -> Value {
    let mut element = json!({"id": id, "type": "shape", "shapeType": "rectangle", "x": 10, "y": 10, "width": 20, "height": 20, "fill": "#00AA55"});
    element.as_object_mut().expect("object").extend(extra.as_object().expect("object").clone());
    element
}

fn effect(kind: &str, category: &str, order: u32) -> Value {
    json!({"id": format!("a{order}"), "type": kind, "category": category, "duration": 1.5, "delay": 0.25, "trigger": "on-click", "order": order})
}

#[test]
fn animations_come_back_with_their_settings() {
    let kinds = [("fade-in", "entrance"), ("wipe-in", "entrance"), ("zoom-out", "exit"), ("disappear", "exit"), ("spin", "emphasis"), ("grow-shrink", "emphasis"), ("path-line-right", "motion-path")];
    for (kind, category) in kinds {
        let animation = effect(kind, category, 1);
        let found = one(boxed("e", json!({"animations": [animation]})))["animations"][0].clone();
        let names: &[&str] = if kind == "disappear" { &["type", "category", "delay", "trigger"] } else { &["type", "category", "duration", "delay", "trigger"] };
        assert_eq!(picks(&found, names), picks(&animation, names));
    }
}

#[test]
fn clicks_on_another_shape_start_an_animation() {
    let mut second = effect("fly-in", "entrance", 1);
    second["triggerElementId"] = json!("button");
    second["direction"] = json!("left");
    let deck = open(&save(json!({"slides": [{"id": "s", "elements": [boxed("button", json!({})), boxed("moved", json!({"animations": [second]}))]}]})));
    let elements = &deck["slides"][0]["elements"];
    assert_eq!(elements[1]["animations"][0]["triggerElementId"], elements[0]["id"]);
    assert_eq!(elements[1]["animations"][0]["direction"], "left");
}

#[test]
fn text_can_appear_by_paragraph_and_repeat() {
    let mut animation = effect("fade-in", "entrance", 1);
    animation["animateText"] = json!("paragraph");
    animation["repeat"] = json!(3);
    animation["autoReverse"] = json!(true);
    let found = one(json!({"id": "t", "type": "text", "x": 5, "y": 5, "width": 50, "height": 40, "text": "Một\nHai", "animations": [animation]}));
    assert_eq!(found["animations"].as_array().map(Vec::len), Some(1));
    assert_eq!(picks(&found["animations"][0], &["animateText", "repeat", "autoReverse"]), json!({"animateText": "paragraph", "repeat": 3, "autoReverse": true}));
}

#[test]
fn sound_and_film_are_embedded() {
    let sound = one(json!({"type": "audio", "x": 5, "y": 5, "width": 10, "height": 10, "audioData": {"url": SOUND, "name": "a.mp3", "autoplay": true, "loop": true, "volume": 0.4, "playAcrossSlides": true, "hideDuringShow": true}}));
    let wanted = json!({"url": SOUND, "autoplay": true, "loop": true, "volume": 0.4, "playAcrossSlides": true, "hideDuringShow": true});
    assert_eq!(picks(&sound["audioData"], &["url", "autoplay", "loop", "volume", "playAcrossSlides", "hideDuringShow"]), wanted);
    let film = one(json!({"type": "video", "x": 5, "y": 5, "width": 40, "height": 40, "videoData": {"url": FILM, "autoplay": true}}));
    assert_eq!((&film["videoData"]["url"], &film["videoData"]["autoplay"]), (&json!(FILM), &json!(true)));
}

#[test]
fn comments_stay_on_their_shape_with_their_replies() {
    let reply = json!({"id": "r", "author": "Trần Thị B", "text": "Đã sửa", "createdAt": 1_766_600_100_000_i64});
    let comment = json!({"id": "c", "author": "Nguyễn Văn A", "text": "Xem lại\nchỗ này", "createdAt": 1_766_600_000_000_i64, "elementId": "e", "resolved": true, "position": {"x": 1, "y": 2}, "replies": [reply]});
    let bytes = save(json!({"slides": [{"id": "s", "elements": [boxed("e", json!({}))], "comments": [comment]}]}));
    let slide = &open(&bytes)["slides"][0];
    let found = &slide["comments"][0];
    let names = ["author", "text", "createdAt", "resolved", "position"];
    assert_eq!(picks(found, &names), picks(&comment, &names));
    assert_eq!(found["elementId"], slide["elements"][0]["id"]);
    assert_eq!(picks(&found["replies"][0], &["author", "text", "createdAt"]), picks(&reply, &["author", "text", "createdAt"]));
    assert!(part(&bytes, "ppt/authors.xml").contains("initials=\"NVA\""));
}

#[test]
fn transitions_and_equations_survive() {
    let math = "<m:oMath xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>";
    let text = json!({"type": "text", "x": 5, "y": 5, "width": 40, "height": 20, "text": "y = a/b", "textMarks": [{"start": 4, "text": "a/b", "equation": math}]});
    let deck = open(&save(json!({"slides": [{"id": "s", "transition": {"type": "push", "direction": "from-left", "duration": 1.5}, "elements": [text]}]})));
    let slide = &deck["slides"][0];
    assert_eq!(picks(&slide["transition"], &["type", "direction", "duration"]), json!({"type": "push", "direction": "from-left", "duration": 1.5}));
    let kept = slide["elements"][0]["textMarks"].to_string();
    assert!(kept.contains("<m:num><m:r><m:t>a</m:t></m:r></m:num>"), "{deck}");
}

#[test]
fn smart_art_becomes_native_shapes() {
    let art = json!({"type": "smartart", "x": 5, "y": 5, "width": 80, "height": 40, "smartArtItems": [{"title": "Bước 1", "desc": "Chuẩn bị"}, {"title": "Bước 2", "desc": "Làm"}]});
    let deck = open(&save(json!({"slides": [{"id": "s", "elements": [art]}]})));
    let elements = deck["slides"][0]["elements"].as_array().expect("elements");
    let texts: Vec<&str> = elements.iter().filter_map(|element| element["text"].as_str()).collect();
    assert_eq!(texts, ["Bước 1\nChuẩn bị", "Bước 2\nLàm"]);
}
