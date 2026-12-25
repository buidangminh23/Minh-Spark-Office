mod common;

use common::{altered, assert_whole, names, open, part, save};
use office_deck::{read, write};
use serde_json::{json, Value};

const EXTRA: &str = "customXml/item1.xml";
const EXTRA_LINK: &str = "<Relationship Id=\"rId900\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml\" Target=\"../../customXml/item1.xml\"/></Relationships>";

fn text(id: &str, shown: &str) -> Value {
    json!({"id": id, "type": "text", "x": 10, "y": 20, "width": 50, "height": 30, "text": shown, "fontSize": 24, "color": "#112233"})
}

fn slide(id: &str, elements: Value) -> Value {
    json!({"id": id, "elements": elements})
}

fn chart() -> Value {
    json!({"id": "c", "type": "chart", "chartType": "column", "x": 10, "y": 55, "width": 50, "height": 40, "chartCategories": ["A", "B"], "chartSeries": [{"name": "Thu", "values": [1, 2], "color": "#FF0000"}]})
}

fn source() -> Vec<u8> {
    let mut linked = text("a", "Trang một");
    linked["link"] = json!({"kind": "slide", "slideId": "s3"});
    let slides = json!([slide("s1", json!([linked])), slide("s2", json!([text("b", "Trang hai"), chart()])), slide("s3", json!([text("d", "Trang ba")]))]);
    let sections = json!([{"id": "p", "name": "Đầu"}, {"id": "q", "name": "Cuối"}]);
    let mut deck = json!({"slides": slides, "sections": sections, "customShows": [{"id": "w", "name": "Ngắn", "slideIds": ["s1", "s3"]}]});
    for (index, owner) in ["p", "p", "q"].iter().enumerate() {
        deck["slides"][index]["sectionId"] = json!(owner);
    }
    altered(&save(deck), &[
        ("ppt/slides/slide1.xml", &|xml| xml.replace("</p:cSld>", "<p:custDataLst><p:tags r:id=\"rId900\"/></p:custDataLst></p:cSld>").replace("<p:custDataLst>", "<!--kept--><p:custDataLst>")),
        ("ppt/slides/_rels/slide1.xml.rels", &|xml| xml.replace("</Relationships>", EXTRA_LINK)),
        (EXTRA, &|_| "<tags/>".to_owned()),
        ("ppt/charts/chart1.xml", &|xml| xml.replace("</c:chartSpace>", "<!--own chart--></c:chartSpace>")),
        ("[Content_Types].xml", &|xml| xml.replace("</Types>", "<Override PartName=\"/customXml/item1.xml\" ContentType=\"application/xml\"/></Types>")),
    ])
}

fn deck_of(bytes: &[u8]) -> Value {
    serde_json::from_slice(&read(bytes, "Thử").expect("read").content).expect("json")
}

fn export(deck: &Value, original: &[u8]) -> Vec<u8> {
    let bytes = write(deck.to_string().as_bytes(), "Thử", Some(original)).expect("write");
    assert_whole(&bytes);
    bytes
}

fn shown(bytes: &[u8]) -> Vec<String> {
    open(bytes)["slides"].as_array().expect("slides").iter().map(|slide| slide["elements"][0]["text"].as_str().unwrap_or_default().to_owned()).collect()
}

#[test]
fn an_untouched_deck_is_the_same_file() {
    let original = source();
    assert_whole(&original);
    assert_eq!(export(&deck_of(&original), &original), original);
}

#[test]
fn one_changed_slide_leaves_the_others_alone() {
    let original = source();
    let mut deck = deck_of(&original);
    deck["presentation"]["slides"][1]["elements"][0]["text"] = json!("Đã đổi");
    let bytes = export(&deck, &original);
    assert_eq!(shown(&bytes), ["Trang một", "Đã đổi", "Trang ba"]);
    for path in ["ppt/slides/slide1.xml", "ppt/slides/slide3.xml", EXTRA, "ppt/theme/theme1.xml"] {
        assert_eq!(part(&bytes, path), part(&original, path), "{path}");
    }
    let ids = |bytes: &[u8]| part(bytes, "ppt/presentation.xml").split_once("<p:sldIdLst>").expect("list").1.split_once("</p:sldIdLst>").expect("list").0.to_owned();
    assert_eq!(ids(&bytes), ids(&original));
    assert!(!names(&bytes).contains(&"ppt/slides/slide2.xml".to_owned()));
    let kept = part(&bytes, "ppt/charts/chart1.xml");
    assert!(kept.contains("<!--own chart-->") && !names(&bytes).contains(&"ppt/charts/chart2.xml".to_owned()));
    let found = open(&bytes);
    assert_eq!(found["slides"][0]["elements"][0]["link"]["slideId"], found["slides"][2]["id"]);
}

#[test]
fn links_follow_a_slide_that_was_rebuilt() {
    let original = source();
    let mut deck = deck_of(&original);
    deck["presentation"]["slides"][2]["elements"][0]["text"] = json!("Khác");
    let found = open(&export(&deck, &original));
    assert_eq!(found["slides"][0]["elements"][0]["link"]["slideId"], found["slides"][2]["id"]);
    assert_eq!(found["slides"][2]["elements"][0]["text"], "Khác");
}

#[test]
fn a_changed_chart_is_written_again() {
    let original = source();
    let mut deck = deck_of(&original);
    deck["presentation"]["slides"][1]["elements"][1]["chartSeries"][0]["values"] = json!([5, 6]);
    let bytes = export(&deck, &original);
    assert_eq!(open(&bytes)["slides"][1]["elements"][1]["chartSeries"][0]["values"], json!([5, 6]));
    assert!(!names(&bytes).iter().filter(|name| name.starts_with("ppt/charts/chart")).any(|name| part(&bytes, name).contains("own chart")));
}

#[test]
fn slides_can_be_moved_copied_added_and_removed() {
    let original = source();
    let mut deck = deck_of(&original);
    let slides = deck["presentation"]["slides"].as_array().expect("slides").clone();
    let mut copy = slides[1].clone();
    copy["id"] = json!("copy");
    deck["presentation"]["slides"] = json!([slides[1], slide("new", json!([text("n", "Mới")])), slides[0], copy]);
    let bytes = export(&deck, &original);
    assert_eq!(shown(&bytes), ["Trang hai", "Mới", "Trang một", "Trang hai"]);
    assert!(!names(&bytes).contains(&"ppt/slides/slide3.xml".to_owned()));
    assert!(part(&original, "ppt/slides/slide1.xml").contains("hlinkClick"));
    let first = part(&bytes, "ppt/slides/slide1.xml");
    assert!(first.contains("<!--kept-->") && !first.contains("hlinkClick"), "{first}");
    let found = open(&bytes);
    assert_eq!(found["customShows"][0]["slideIds"], json!([found["slides"][2]["id"]]));
    assert_eq!(found["slides"][3]["elements"][1]["chartSeries"][0]["values"], json!([1, 2]));
}

#[test]
fn sections_can_be_renamed_and_reassigned() {
    let original = source();
    let mut deck = deck_of(&original);
    deck["presentation"]["sections"][1]["name"] = json!("Kết");
    deck["presentation"]["slides"][1]["sectionId"] = deck["presentation"]["sections"][1]["id"].clone();
    let bytes = export(&deck, &original);
    let found = open(&bytes);
    let names: Vec<&Value> = found["sections"].as_array().expect("sections").iter().map(|section| &section["name"]).collect();
    assert_eq!(names, ["Đầu", "Kết"]);
    assert_eq!(found["slides"][1]["sectionId"], found["sections"][1]["id"]);
    assert_eq!(part(&bytes, "ppt/slides/slide2.xml"), part(&original, "ppt/slides/slide2.xml"));
}

#[test]
fn a_comment_does_not_rebuild_its_slide() {
    let original = source();
    let mut deck = deck_of(&original);
    let comment = |id: &str, shown: &str, element: &Value| json!({"id": id, "author": "Nguyễn Văn A", "text": shown, "createdAt": 1_766_600_000_000_i64, "elementId": element, "position": {"x": 1, "y": 1}});
    let element = deck["presentation"]["slides"][0]["elements"][0]["id"].clone();
    deck["presentation"]["slides"][0]["comments"] = json!([comment("m", "Xem lại", &element)]);
    let first = export(&deck, &original);
    assert!(part(&first, "ppt/slides/slide1.xml").contains("<!--kept-->"));
    let mut again = deck_of(&first);
    assert_eq!(again["presentation"]["slides"][0]["comments"][0]["text"], "Xem lại");
    assert_eq!(again["presentation"]["slides"][0]["comments"][0]["elementId"], again["presentation"]["slides"][0]["elements"][0]["id"]);
    assert_eq!(export(&again, &first), first);
    let mut other = comment("k", "Thêm", &Value::Null);
    other["author"] = json!("Trần Thị B");
    again["presentation"]["slides"][2]["comments"] = json!([other]);
    again["presentation"]["slides"][1]["elements"][0]["text"] = json!("Đổi");
    let second = export(&again, &first);
    let found = open(&second);
    assert_eq!((&found["slides"][0]["comments"][0]["author"], &found["slides"][2]["comments"][0]["author"]), (&json!("Nguyễn Văn A"), &json!("Trần Thị B")));
    assert!(part(&second, "ppt/slides/slide1.xml").contains("<!--kept-->"));
    found["slides"].as_array().expect("slides").iter().for_each(|slide| assert!(slide["elements"][0]["type"] == "text"));
}

#[test]
fn slides_fit_an_original_of_another_size() {
    let original = altered(&source(), &[("ppt/presentation.xml", &|xml| xml.replace("cx=\"12192000\" cy=\"6858000\"", "cx=\"9144000\" cy=\"5143500\""))]);
    let mut deck = deck_of(&original);
    deck["presentation"]["slides"][2]["elements"][0]["text"] = json!("Vừa khổ");
    let bytes = export(&deck, &original);
    let (found, wanted) = (&open(&bytes)["slides"][2]["elements"][0], &deck["presentation"]["slides"][2]["elements"][0]);
    assert_eq!(found["text"], "Vừa khổ");
    for name in ["x", "y", "width", "height", "fontSize"] {
        let gap = found[name].as_f64().expect("number") - wanted[name].as_f64().expect("number");
        assert!(gap.abs() < 0.05, "{name}: {found} {wanted}");
    }
}

#[test]
fn an_original_that_cannot_be_used_is_left_out() {
    let deck = json!({"kind": "slide", "presentation": {"slides": [slide("s", json!([text("a", "Chữ")]))]}});
    let bytes = write(deck.to_string().as_bytes(), "Thử", Some(b"not a package")).expect("write");
    assert_eq!(shown(&bytes), ["Chữ"]);
    let mut wide = deck_of(&source());
    wide["presentation"]["aspectRatio"] = json!("4:3");
    let bytes = export(&wide, &source());
    assert!(!names(&bytes).contains(&EXTRA.to_owned()));
}
