use crate::charts::{grouped, significant};
use crate::drawing_edits::{smart_rows, ChartTable};
use crate::icon_table::ICON_GROUPS;
use crate::paint_tests::{elements, is_dark, slide};
use crate::samples::{ids, open, picture, single, text_of};
use crate::svg_path::read_path;
use crate::{ChartKind, Document, Media, SmartKind};

const FULL: &str = r#""x":0,"y":0,"width":100,"height":100"#;

fn element(kind: &str, rest: &str) -> String {
    format!(r#"{{"id":"a","type":"{kind}",{FULL}{rest}}}"#)
}

fn chart(kind: &str, rest: &str) -> String {
    element("chart", &format!(r##","chartType":"{kind}","chartTitle":"Doanh thu","chartCategories":["Q1","Q2"],"chartSeries":[{{"name":"Một","values":[10,20],"color":"#FF0000","kept":1}},{{"name":"Hai","values":[30,40],"color":"#0000FF"}}]{rest}"##))
}

fn has(json: &str, color: [u8; 3]) -> bool {
    elements(json).any(0..960, 0..540, |pixel| pixel == color)
}

fn survives(json: &str, edit: impl FnOnce(&mut Document)) -> Document {
    let mut document = open(&single(json));
    let before = text_of(&document);
    edit(&mut document);
    let after = text_of(&document);
    assert_ne!(before, after);
    assert!(document.undo().is_some());
    assert_eq!(text_of(&document), before);
    assert!(document.redo().is_some());
    open(&text_of(&document))
}

#[test]
fn every_chart_type_is_drawn_with_the_colors_of_its_series() {
    for kind in ["column", "bar", "line", "scatter"] {
        for rest in ["", r#","chartGrouping":"stacked""#, r#","chartGrouping":"percentStacked","chartLegend":true"#, r#","chartYAxis":{"title":"Tỷ đồng","min":5,"max":45,"majorUnit":10},"chartXAxis":{"title":"Quý"}"#] {
            let json = chart(kind, rest);
            assert!(has(&json, [255, 0, 0]) && has(&json, [0, 0, 255]), "{kind} {rest}");
        }
    }
    for kind in ["pie", "doughnut"] {
        assert!(has(&chart(kind, ""), [2, 132, 199]) && has(&chart(kind, ""), [22, 163, 74]), "{kind}");
    }
    let shot = elements(&chart("doughnut", ""));
    assert_eq!(shot.at(30 + 130 * 540 / 240, 270), [255, 255, 255]);
}

#[test]
fn grouped_columns_stand_on_the_floor_and_negative_ones_hang() {
    let shot = elements(&chart("column", ""));
    assert_eq!(shot.at(240, 480), [255, 0, 0]);
    assert_eq!(shot.at(262, 480), [0, 0, 255]);
    let negative = element("chart", r##","chartType":"column","chartCategories":["A"],"chartSeries":[{"name":"S","values":[-10],"color":"#FF0000"}]"##);
    let shot = elements(&negative);
    assert_eq!(shot.at(500, 300), [255, 0, 0]);
}

#[test]
fn broken_chart_numbers_do_not_break_the_slide() {
    for rest in [
        r#","chartType":"column","chartCategories":[],"chartSeries":[]"#,
        r#","chartType":"line","chartCategories":[null],"chartSeries":[{"values":[null,1e308,-1e308]}]"#,
        r#","chartType":"scatter","chartCategories":[],"chartSeries":[{"name":"S","values":[1e308,-1e308],"xValues":[0]}],"chartYAxis":{"majorUnit":1e-300}"#,
        r#","chartType":"column","chartCategories":["A"],"chartSeries":[{"values":[5]}],"chartGapWidth":-100,"chartGrouping":"stacked""#,
        r#","chartType":"bar","chartCategories":["A"],"chartSeries":[{"values":[5]}],"chartXAxis":{"min":9,"max":3}"#,
        "",
    ] {
        elements(&element("chart", rest));
    }
}

#[test]
fn chart_data_and_type_are_edited_and_unknown_fields_stay() {
    let table = ChartTable { title: "Mới".to_owned(), categories: "Q1; Q2; Q3".to_owned(), series: vec!["Một: 1,5; 2; 3".to_owned(), String::new(), "Ba: 7; 8; 9".to_owned()] };
    let document = survives(&chart("column", ""), |document| document.set_chart_table(0, &ids(&["a"])[0], &table).unwrap());
    let element = document.element(0, "a").unwrap();
    assert_eq!(ChartTable::of(element).unwrap().series, ["Một: 1.5; 2; 3", "Ba: 7; 8; 9"]);
    assert!(text_of(&document).contains(r#""kept":1"#));
    let same = ChartTable::of(element).unwrap();
    let mut again = open(&text_of(&document));
    again.set_chart_table(0, &ids(&["a"])[0], &same).unwrap();
    assert_eq!(text_of(&again), text_of(&document));
    let document = survives(&chart("scatter", ""), |document| document.set_chart_table(0, &ids(&["a"])[0], &ChartTable { series: vec!["Một: 2 5; 4 6".to_owned()], ..Default::default() }).unwrap());
    assert!(text_of(&document).contains(r#""xValues":[2.0,4.0]"#) || text_of(&document).contains(r#""xValues":[2,4]"#));
    let bad = ChartTable { series: vec!["Một: ba".to_owned()], ..Default::default() };
    assert!(open(&single(&chart("bar", ""))).set_chart_table(0, &ids(&["a"])[0], &bad).is_err());
    survives(&chart("column", ""), |document| document.set_chart_kind(0, &ids(&["a"]), ChartKind::Pie).unwrap());
}

#[test]
fn numbers_on_axes_read_like_the_web() {
    assert_eq!([significant(0.1 + 0.2, 4), significant(12345.0, 4), significant(-2.5, 4), significant(0.0, 4)], ["0.3", "12350", "-2.5", "0"]);
    assert_eq!([grouped(1234567.0, 8), grouped(-1500.25, 8), grouped(100.0, 8)], ["1,234,567", "-1,500.25", "100"]);
}

#[test]
fn smart_art_is_drawn_and_its_items_are_edited() {
    for (kind, id, _) in SmartKind::ALL {
        let json = element("smartart", &format!(r##","smartArtType":"{id}","smartArtItems":[{{"title":"Một","desc":"Chi tiết","color":"#FF0000","icon":"x"}},{{"title":"Hai","desc":""}}]"##));
        assert!(has(&json, [255, 0, 0]) && has(&json, [2, 132, 199]) && has(&json, [255, 255, 255]), "{id}");
        assert_eq!(SmartKind::read(id), Some(kind));
        let rows = vec![("Mở".to_owned(), "đầu".to_owned()), (String::new(), String::new()), ("Ba".to_owned(), String::new())];
        let document = survives(&json, |document| document.set_smart_rows(0, &ids(&["a"])[0], &rows).unwrap());
        assert_eq!(smart_rows(document.element(0, "a").unwrap()), [rows[0].clone(), rows[2].clone()]);
        assert!(text_of(&document).contains(r#""icon":"x""#));
    }
}

#[test]
fn text_becomes_smart_art() {
    let json = element("text", r#","text":"1. Khởi động: họp nhóm\n• Làm - kiểm tra\n\nXong""#);
    let document = survives(&json, |document| document.set_smart_kind(0, &ids(&["a"]), SmartKind::Cycle).unwrap());
    let rows = smart_rows(document.element(0, "a").unwrap());
    assert_eq!(rows.iter().map(|(title, detail)| (title.as_str(), detail.as_str())).collect::<Vec<_>>(), [("Khởi động", "họp nhóm"), ("Làm", "kiểm tra"), ("Xong", "")]);
}

#[test]
fn every_icon_can_be_drawn() {
    for icon in ICON_GROUPS.iter().flat_map(|group| group.icons) {
        assert!(read_path(icon.outline).is_some_and(|path| path.bounds().left() >= 0.0 && path.bounds().right() <= 24.5), "{}", icon.id);
    }
    assert!(has(&element("icon", r##","iconName":"heart","fill":"#FF0000","strokeWidth":4"##), [255, 0, 0]));
    assert!(has(&element("icon", r##","iconName":"no-such-icon","color":"#FF0000""##), [255, 0, 0]));
}

#[test]
fn formulas_are_laid_out_or_shown_as_written_and_edited() {
    for formula in [r"\\frac{a}{b} + \\sqrt{x}", r"\\unknown{x}"] {
        let shot = elements(&element("math", &format!(r#","mathFormula":"{formula}""#)));
        assert!(shot.any(300..660, 200..300, is_dark), "{formula}");
    }
    let document = survives(&element("math", r#","mathFormula":"a","kept":true"#), |document| document.set_formula(0, &ids(&["a"])[0], r"\pi r^2").unwrap());
    assert_eq!(document.formula(0, &ids(&["a"])[0]).as_deref(), Some(r"\pi r^2"));
    assert!(text_of(&document).contains(r#""kept":true"#));
}

#[test]
fn cards_show_what_is_not_played() {
    let poster = picture(8, 8, |_, _| [0, 200, 0, 255]);
    let cards = [
        ("ink", r##","inkPoints":[10,10,90,90],"inkColor":"#FF0000","inkWidth":8"##.to_owned(), [255, 0, 0]),
        ("code", r#","codeContent":"let a = 1;","codeLang":"rust""#.to_owned(), [15, 23, 42]),
        ("countdown", r#","countdownData":{"duration":300,"remaining":20,"running":false}"#.to_owned(), [239, 68, 68]),
        ("poll", r#","pollData":{"question":"Chọn?","options":[{"id":"1","text":"A","votes":3},{"id":"2","text":"B","votes":0}]}"#.to_owned(), [241, 245, 249]),
        ("zoom", r#","zoomSlideId":"s""#.to_owned(), [0, 120, 212]),
        ("cameo", r#","cameoData":{"shape":"circle"}"#.to_owned(), [30, 41, 59]),
        ("audio", r#","audioData":{"url":"data:audio/mp3;base64,AAAA","name":"Nhạc"}"#.to_owned(), [216, 59, 1]),
        ("object", r#","objectData":{"name":"a.xlsx","size":2048,"url":""}"#.to_owned(), [248, 250, 252]),
        ("video", r#","videoData":{"url":"https://example.com/a.mp4"}"#.to_owned(), [0, 0, 0]),
        ("video", format!(r#","videoData":{{"url":"","poster":"{poster}"}}"#), [0, 200, 0]),
    ];
    for (kind, rest, color) in cards {
        assert!(has(&element(kind, &rest), color), "{kind}");
        elements(&element(kind, ""));
        survives(&element(kind, &rest), |document| document.change(0, &ids(&["a"]), &crate::ElementChange::Rotation(20.0)).unwrap());
    }
    let shot = elements(&element("3d", r##","model3d":{"type":"cube","rotX":0,"rotY":0,"color":"#FF0000"}"##));
    assert!(shot.any(430..530, 220..320, |[red, green, _]| red > 200 && green < 60));
}

#[test]
fn drawings_are_added_with_the_defaults_of_the_web() {
    let mut document = open(&single(""));
    let added = [
        document.add_chart(0, ChartKind::Line).unwrap(),
        document.add_smart_art(0, SmartKind::Process).unwrap(),
        document.add_icon(0, "rocket").unwrap(),
        document.add_formula(0, "x^2").unwrap(),
    ];
    let document = open(&text_of(&document));
    let types: Vec<_> = added.iter().map(|id| document.element(0, id).unwrap().fields.text("type").unwrap()).collect();
    assert_eq!(types, ["chart", "smartart", "icon", "math"]);
    assert!(slide(&document, 0, 960, 540).any(0..960, 0..540, |pixel| pixel == [2, 132, 199]));
}

#[test]
fn fields_symbols_and_media_are_inserted() {
    let mut document = open(&single(""));
    let number = document.put_slide_number(0, &[]).unwrap().unwrap();
    assert!(document.put_date(0, std::slice::from_ref(&number), "HH:mm").unwrap().is_none());
    document.put_date(0, &[], "yyyy").unwrap().unwrap();
    document.add_symbol(0, "Ω").unwrap();
    document.add_model(0).unwrap();
    document.add_media(0, Media::Video, ("a.mp4", "data:video/mp4;base64,AAAA")).unwrap();
    document.add_media(0, Media::Audio, ("a.mp3", "data:audio/mpeg;base64,AAAA")).unwrap();
    let saved = open(&text_of(&document));
    assert_eq!(saved.slide(0).unwrap().elements.len(), 6);
    assert_eq!(saved.element(0, &number).unwrap().fields.text("field").as_deref(), Some("date"));
    slide(&saved, 0, 960, 540);
}
