use crate::document::{Document, Grouping};
use crate::element::ElementId;
use crate::merging::MergeList;
use crate::samples::{deck, ids, open, single, text_of};
use crate::sheet_links::{LinkedData, Series, SheetLink};
use crate::IDEAS;

const WORDS: &str = r##"{"id":"t","type":"text","x":5,"y":5,"width":50,"height":20,"text":"Kế hoạch","isTitle":true},{"id":"b","type":"text","x":5,"y":30,"width":50,"height":20,"text":"Một"},{"id":"c","type":"text","x":5,"y":50,"width":50,"height":20,"text":"Hai"},{"id":"d","type":"shape","shapeType":"circle","x":80,"y":80,"width":5,"height":5}"##;
const PICTURE: &str = r##"{"id":"p","type":"image","src":"","x":5,"y":5,"width":40,"height":20}"##;
const CARD: &str = r##"{"id":"n","type":"text","x":5,"y":5,"width":50,"height":20,"text":"Gửi {{ ho_ten }} và {{la}}","textMarks":[{"start":4,"text":"{{ ho_ten }}","bold":true}],"groupId":"g","animations":[{"id":"x","type":"fade","triggerElementId":"m"}]},{"id":"m","type":"table","x":5,"y":50,"width":50,"height":20,"tableRows":1,"tableCols":2,"tableData":[["{{chuc_vu}}","{{{x}}"]],"groupId":"g"}"##;
const DATA: &str = r##"{"id":"t","type":"table","x":5,"y":5,"width":50,"height":20,"tableRows":2,"tableCols":2,"tableData":[["A","B"],["1","2"]],"tableHeaderRow":true,"tableCellStyles":[[{"bold":true},{}],[{"color":"#111111"},{}]],"tableColumnWidths":[1,3]},{"id":"c","type":"chart","chartType":"column","x":5,"y":50,"width":50,"height":20,"chartCategories":["Q1"],"chartSeries":[{"name":"Cũ","values":[1],"color":"#ABCDEF"}]}"##;

fn list(rows: &[&[&str]]) -> MergeList {
    MergeList::of(rows.iter().map(|row| row.iter().map(|cell| (*cell).to_owned()).collect()).collect())
}

fn texts(document: &Document, slide: usize) -> Vec<String> {
    document.slides[slide].elements.iter().map(|element| element.text()).filter(|text| !text.is_empty()).collect()
}

#[test]
fn every_idea_keeps_the_words_and_can_be_undone() {
    for idea in &IDEAS {
        let mut document = open(&single(WORDS));
        let before = text_of(&document);
        let slide = idea.applied_to(document.slide(0).unwrap()).unwrap();
        document.redesign(0, slide).unwrap();
        let shown = texts(&document, 0);
        assert_eq!(shown[0], "Kế hoạch", "{}", idea.title);
        assert!(["Một", "Hai"].iter().all(|words| shown[1..].iter().any(|text| text.lines().any(|line| line == *words))), "{}: {shown:?}", idea.title);
        assert!(document.slides[0].index_of("d").is_some());
        let after = text_of(&document);
        assert_eq!(text_of(&open(&after)), after);
        document.undo().unwrap();
        assert_eq!(text_of(&document), before);
    }
}

#[test]
fn pictures_take_the_place_kept_for_them() {
    let document = open(&single(&format!("{WORDS},{PICTURE}")));
    let slide = document.slide(0).unwrap();
    let placed: Vec<bool> = IDEAS.iter().map(|idea| idea.holds_media(slide)).collect();
    assert_eq!(placed, [true, true, false, true, false, false]);
    let designed = IDEAS[0].applied_to(slide).unwrap();
    let frame = designed.element("p").unwrap().frame();
    assert_eq!((frame.x, frame.width, frame.height), (66.0, 26.0, 13.0));
    assert_eq!(designed.elements.iter().filter(|element| element.id.starts_with("card-")).count(), 2);
    let kept = IDEAS[4].applied_to(slide).unwrap();
    assert_eq!(kept.element("p").unwrap().frame().x, 5.0);
}

#[test]
fn an_empty_slide_shows_the_sample_words() {
    let document = open(&single(""));
    let designed = IDEAS[3].applied_to(document.slide(0).unwrap()).unwrap();
    assert_eq!(designed.elements[0].text(), "Tiêu đề bài thuyết trình");
    assert!(designed.elements[1].text().starts_with("BƯỚC 1\n\nÝ TƯỞNG\n\n"));
}

#[test]
fn each_record_gets_its_own_filled_slide() {
    let mut document = open(&single(CARD));
    assert_eq!(document.merge_tags(0).unwrap(), ["ho_ten", "la", "chuc_vu", "x"]);
    let people = list(&[&["ho_ten", "chuc_vu"], &["Nguyễn Văn A", "Kỹ sư"], &["", ""], &["Trần Thị B"]]);
    assert_eq!(people.len(), 2);
    let before = text_of(&document);
    document.merge_slides(0, &people).unwrap();
    assert_eq!(document.slide_count(), 3);
    assert_eq!(texts(&document, 1), ["Gửi Nguyễn Văn A và {{la}}"]);
    let (first, second) = (&document.slides[1].elements, &document.slides[2].elements);
    assert!(first[0].fields.raw("textMarks").unwrap().get().contains(r#""text":"Nguyễn Văn A""#));
    assert_eq!(first[1].fields.raw("tableData").unwrap().get(), r#"[["Kỹ sư","{{{x}}"]]"#);
    assert_eq!(second[1].fields.raw("tableData").unwrap().get(), r#"[["","{{{x}}"]]"#);
    assert!(first[0].group() == first[1].group() && first[0].group() != second[0].group());
    assert!(first[0].fields.raw("animations").unwrap().get().contains(first[1].id.as_ref()));
    assert!(document.slides[1].fields.text("notes").unwrap().ends_with("cho: Nguyễn Văn A"));
    document.undo().unwrap();
    assert_eq!(text_of(&document), before);
}

#[test]
fn a_table_and_a_chart_follow_the_cells_of_a_sheet() {
    let mut document = open(&single(DATA));
    let link = SheetLink { file: "f".into(), name: "Doanh thu".into(), range: "Q1!A1:C3".into(), synced: "08:00".into() };
    let rows = [["Tên", "Số", "Ghi chú"], ["An", "1", ""], ["Bình", "2", ""]].map(|row| row.map(str::to_owned).to_vec()).to_vec();
    let [table, chart]: [ElementId; 2] = ids(&["t", "c"]).try_into().unwrap();
    document.link_to_sheet(0, &table, (&link, &LinkedData::Table(rows))).unwrap();
    let shown = document.element(0, &table).unwrap().fields.clone();
    assert_eq!((shown.number("tableRows"), shown.number("tableCols")), (Some(3.0), Some(3.0)));
    assert_eq!(shown.raw("tableColumnWidths").unwrap().get(), "[1,3,3]");
    assert!(shown.raw("tableCellStyles").unwrap().get().ends_with(r##"[{"color":"#111111"},{},{}]]"##));
    assert_eq!(SheetLink::of(document.element(0, &table).unwrap()), Some(link.clone()));
    let data = LinkedData::Chart { categories: vec!["An".into()], series: vec![Series { name: "Số".into(), values: vec![7.5] }, Series { name: "Nữa".into(), values: vec![1.0] }] };
    document.link_to_sheet(0, &chart, (&link, &data)).unwrap();
    let series = document.element(0, &chart).unwrap().fields.raw("chartSeries").unwrap().get().to_owned();
    assert!(series.contains("#ABCDEF") && series.contains("#7C3AED") && series.contains("7.5"), "{series}");
    assert!(document.link_to_sheet(0, &table, (&link, &data)).is_err());
}

#[test]
fn a_real_deck_keeps_its_other_slides() {
    let mut document = deck();
    let slide = IDEAS[5].applied_to(document.slide(0).unwrap()).unwrap();
    document.close_group();
    document.replace_slide(Grouping::Alone, 0, Vec::new(), slide).unwrap();
    assert_eq!(document.slide_count(), 2);
    assert!(document.slides[0].index_of("d").is_some() && document.slides[0].fields.raw("comments").is_some());
}
