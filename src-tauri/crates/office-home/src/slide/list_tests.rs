use super::tests::{deck, fill, picked};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, FormField, PaneRow};
use office_core::{FileKind, FileMeta, Scope};
use slint::Model;

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn rows(bench: &Bench) -> Vec<PaneRow> {
    bench.app.slides().get_pane_rows().iter().collect()
}

fn write(bench: &Bench, words: &str) {
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed(words.into());
    bench.app.end_text();
}

fn words(bench: &Bench, slide: usize) -> Vec<String> {
    bench.app.with_deck(|deck| deck.document.slide(slide).unwrap().elements.iter().map(|element| element.text()).filter(|text| !text.is_empty()).collect()).unwrap()
}

fn pages(bench: &Bench) -> usize {
    bench.app.with_deck(|deck| deck.document.slide_count()).unwrap()
}

fn picked_field(bench: &Bench, key: &str) -> String {
    bench.app.with_deck(|deck| deck.picked()[0].fields.raw(key).map(|raw| raw.get().to_owned())).flatten().unwrap_or_default()
}

fn put_book(bench: &Bench) {
    let cells = r#"{"0":{"0":{"v":"Quý"},"1":{"v":"Doanh thu"}},"1":{"0":{"v":"Q1"},"1":{"v":12.5,"t":2}},"2":{"0":{"v":"Q2"},"1":{"v":"1.234,5"}},"3":{"0":{"v":"Q3"},"1":{"v":"chưa có"}}}"#;
    let content = format!(r#"{{"kind":"sheet","workbook":{{"id":"w","name":"Số liệu","appVersion":"1","locale":"viVN","styles":{{}},"sheetOrder":["a"],"sheets":{{"a":{{"id":"a","name":"Quý 1","cellData":{cells},"rowCount":20,"columnCount":10}}}}}}}}"#);
    let file = FileMeta { id: "book".into(), name: "Số liệu".into(), kind: FileKind::Sheet, created_at: 1.0, updated_at: 1.0, opened_at: 1.0, starred: false, deleted_at: None, size: 1.0, preview: String::new() };
    bench.app.core.save_file(&Scope::Drafts, file, Some(content.as_bytes())).unwrap();
}

fn choose(bench: &Bench, name: &str) {
    let fields = bench.app.editor().get_fields();
    let field = fields.row_data(0).unwrap();
    let picked = field.choices.iter().position(|choice| choice == name).unwrap() as i32;
    fields.set_row_data(0, FormField { picked, ..field });
    fill(bench, &[]);
}

#[test]
fn ideas_are_drawn_tried_one_after_another_and_undone_once() {
    let (bench, _) = deck();
    write(&bench, "Nội dung riêng");
    let before = words(&bench, 0);
    tool(&bench, "ideas");
    let shown = rows(&bench);
    assert_eq!(shown.len(), 6);
    assert!(shown.iter().all(|row| row.picture.size().width > 0 && !row.on));
    let use_row = |at: usize| bench.app.slides().invoke_pane_pick(shown[at].value.clone(), 0.0, 0.0);
    use_row(3);
    let first = words(&bench, 0);
    assert!(rows(&bench)[3].on && first.iter().any(|text| text.contains("Nội dung riêng")));
    use_row(0);
    use_row(3);
    assert_eq!(words(&bench, 0), first);
    assert_eq!(picked(&bench), 0);
    for _ in 0..3 {
        bench.act(Act::Undo, "");
    }
    assert_eq!(words(&bench, 0), before);
    assert!(rows(&bench).iter().all(|row| !row.on));
    bench.app.rest_decks();
    assert!(bench.app.slides_screen.pane.ideas.borrow().is_none());
}

#[test]
fn a_pasted_list_makes_one_slide_for_each_person() {
    let (bench, _) = deck();
    tool(&bench, "merge");
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    write(&bench, "Kính gửi {{ho_ten}}");
    tool(&bench, "merge");
    assert!(bench.app.editor().get_ask_text().contains("{{ho_ten}}"));
    fill(&bench, &[(0, "ho_ten\n")]);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    let before = pages(&bench);
    fill(&bench, &[(0, "ho_ten;tuoi\nNguyễn Văn A;20\nTrần Thị B;30\n")]);
    assert_eq!((bench.app.editor().get_ask(), pages(&bench)), (Ask::None, before + 2));
    assert!(words(&bench, before + 1).contains(&"Kính gửi Trần Thị B".to_owned()));
    bench.act(Act::Undo, "");
    assert_eq!(pages(&bench), before);
}

#[test]
fn a_chart_and_a_table_take_their_figures_from_a_saved_sheet() {
    let (bench, _) = deck();
    tool(&bench, "sheet-link");
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    tool(&bench, "chart:column");
    put_book(&bench);
    tool(&bench, "sheet-link");
    choose(&bench, "Số liệu");
    assert_eq!(bench.app.editor().get_ask_text(), "Số liệu");
    fill(&bench, &[(1, "A1:B4")]);
    assert!(bench.app.editor().get_ask_error().contains("B4"));
    fill(&bench, &[(1, "A1:B3")]);
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    assert_eq!(picked_field(&bench, "chartCategories"), r#"["Q1","Q2"]"#);
    assert!(picked_field(&bench, "chartSeries").contains("[12.5,1234.5]"));
    assert!(picked_field(&bench, "sheetLink").contains("'Quý 1'!A1:B3"));
    tool(&bench, "table:2x2");
    tool(&bench, "sheet-link");
    choose(&bench, "Số liệu");
    fill(&bench, &[(1, "A2:B4")]);
    assert!(picked_field(&bench, "tableData").contains("chưa có"));
}
