mod common;

use common::{altered, assert_whole, save, Change};
use office_deck::read;
use serde_json::{json, Value};

const THEME: &str = "ppt/theme/theme1.xml";
const LAYOUT: &str = "ppt/slideLayouts/slideLayout2.xml";
const SLIDE: &str = "ppt/slides/slide1.xml";
const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAIN: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";

fn slide(tree: &str) -> String {
    format!("<p:sld xmlns:a=\"{DRAWING}\" xmlns:r=\"{OFFICE}\" xmlns:p=\"{MAIN}\"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{tree}</p:spTree></p:cSld></p:sld>")
}

fn shape(id: u32, slot: &str, [properties, body]: [&str; 2]) -> String {
    format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"S{id}\"/><p:cNvSpPr/><p:nvPr>{slot}</p:nvPr></p:nvSpPr><p:spPr>{properties}</p:spPr><p:txBody><a:bodyPr/>{body}</p:txBody></p:sp>")
}

fn frame([x, y, width, height]: [u32; 4]) -> String {
    format!("<a:xfrm><a:off x=\"{x}\" y=\"{y}\"/><a:ext cx=\"{width}\" cy=\"{height}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom>")
}

fn opened(tree: &str, changes: &[Change]) -> Value {
    let base = save(json!({"slides": [{"id": "a", "layout": "title-content", "elements": []}]}));
    let replaced = |_: &str| slide(tree);
    let mut all: Vec<Change> = vec![(SLIDE, &replaced)];
    all.extend(changes.iter().copied());
    let bytes = altered(&base, &all);
    assert_whole(&bytes);
    let found: Value = serde_json::from_slice(&read(&bytes, "Thử.pptx").expect("read").content).expect("json");
    found["presentation"]["slides"][0]["elements"].clone()
}

fn near(value: &Value, wanted: f64) {
    let found = value.as_f64().expect("number");
    assert!((found - wanted).abs() < 0.02, "{found} {wanted}");
}

#[test]
fn placeholders_take_place_and_style_from_the_layout() {
    let own = frame([1_219_200, 685_800, 2_438_400, 1_371_600]);
    let slot = "<p:ph type=\"body\" idx=\"77\"/>";
    let styled = "<a:lstStyle><a:lvl1pPr algn=\"r\"><a:defRPr sz=\"3000\" b=\"1\"/></a:lvl1pPr></a:lstStyle><a:p/>";
    let held = shape(90, slot, [&own, styled]);
    let layout = |xml: &str| xml.replace("</p:spTree>", &format!("{held}</p:spTree>"));
    let found = opened(&shape(2, slot, ["", "<a:lstStyle/><a:p><a:r><a:t>Kế thừa</a:t></a:r></a:p>"]), &[(LAYOUT, &layout)]);
    assert_eq!((&found[0]["text"], &found[0]["textAlign"], &found[0]["fontWeight"]), (&json!("• Kế thừa"), &json!("right"), &json!("bold")));
    for (name, wanted) in [("x", 10.0), ("y", 10.0), ("width", 20.0), ("height", 20.0)] {
        near(&found[0][name], wanted);
    }
    let larger = opened(&shape(2, slot, ["", "<a:lstStyle/><a:p><a:r><a:rPr sz=\"6000\" b=\"0\"/><a:t>Riêng</a:t></a:r></a:p>"]), &[(LAYOUT, &layout)]);
    assert_eq!(larger[0]["fontWeight"], "normal");
    near(&larger[0]["fontSize"], found[0]["fontSize"].as_f64().expect("size") * 2.0);
}

#[test]
fn theme_colours_and_fonts_reach_the_shapes() {
    let fill = format!("{}<a:solidFill><a:schemeClr val=\"accent1\"><a:lumMod val=\"50000\"/></a:schemeClr></a:solidFill>", frame([0, 0, 1_219_200, 685_800]));
    let body = "<a:lstStyle/><a:p><a:r><a:rPr><a:solidFill><a:schemeClr val=\"accent1\"/></a:solidFill><a:latin typeface=\"+mj-lt\"/></a:rPr><a:t>Màu</a:t></a:r></a:p>";
    let theme = |xml: &str| {
        let accent = xml.find("<a:accent1>").expect("accent")..xml.find("</a:accent1>").expect("accent");
        let xml = xml.replacen(&xml[accent], "<a:accent1><a:srgbClr val=\"C80000\"/>", 1);
        let major = xml.find("<a:majorFont>").expect("fonts")..xml.find("</a:majorFont>").expect("fonts");
        xml.replacen(&xml[major], "<a:majorFont><a:latin typeface=\"Lora\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/>", 1)
    };
    let found = opened(&shape(2, "", [&fill, body]), &[(THEME, &theme)]);
    assert_eq!((&found[0]["fill"], &found[0]["color"]), (&json!("#640000"), &json!("#C80000")));
    assert!(found[0]["fontFamily"].as_str().is_some_and(|font| font.contains("Lora")));
}

#[test]
fn groups_move_and_scale_their_members() {
    let filled = format!("{}<a:solidFill><a:srgbClr val=\"FF0000\"/></a:solidFill>", frame([1_000, 1_000, 500, 500]));
    let member = shape(3, "", [&filled, "<a:p/>"]);
    let group = format!("<p:grpSp><p:nvGrpSpPr><p:cNvPr id=\"2\" name=\"G\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"1219200\" y=\"685800\"/><a:ext cx=\"2438400\" cy=\"1371600\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"2000\" cy=\"2000\"/></a:xfrm></p:grpSpPr>{member}{}</p:grpSp>", member.replace("id=\"3\"", "id=\"4\""));
    let found = opened(&group, &[]);
    for (name, wanted) in [("x", 20.0), ("y", 20.0), ("width", 5.0), ("height", 5.0)] {
        near(&found[0][name], wanted);
    }
    assert!(found[0]["groupId"].is_string());
    assert_eq!(found[0]["groupId"], found[1]["groupId"]);
}

#[test]
fn damaged_files_never_panic() {
    let bytes = save(json!({"slides": [{"id": "a", "elements": [{"type": "text", "x": 1, "y": 1, "width": 9, "height": 9, "text": "Chữ"}]}]}));
    for end in (0..bytes.len()).step_by(997) {
        assert!(read(&bytes[..end], "Thử").is_err());
    }
    for at in (0..bytes.len()).step_by(61) {
        let mut broken = bytes.clone();
        broken[at] ^= 0x55;
        drop(read(&broken, "Thử"));
    }
}
