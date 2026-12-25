use super::tests::{key, stored, submit, words, write, writing};
use crate::sheet::tests::Bench;
use crate::{Act, Popup};
use office_doc::ViewMode;
use serde_json::{json, Value};
use slint::platform::Key;
use slint::Model;

fn json_of(bench: &Bench) -> Value {
    let bytes = bench.app.with_tab(|tab| tab.paper.bytes()).unwrap().unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn first(bench: &Bench) -> Value {
    json_of(bench)["json"]["content"][0].clone()
}

fn rows(bench: &Bench, popup: Popup) -> Vec<(String, bool)> {
    bench.app.fill_popup(popup);
    bench.app.editor().get_rows().iter().map(|row| (row.label.to_string(), row.on)).collect()
}

fn ticked(bench: &Bench, popup: Popup) -> Vec<String> {
    rows(bench, popup).into_iter().filter(|row| row.1).map(|row| row.0).collect()
}

fn pick(bench: &Bench, at: usize, choice: i32) {
    let fields = bench.app.editor().get_fields();
    let mut field = fields.row_data(at).unwrap();
    field.picked = choice;
    fields.set_row_data(at, field);
}

fn type_letters(bench: &Bench, text: &str) {
    text.chars().for_each(|letter| write(bench, &letter.to_string()));
}

#[test]
fn case_changes_from_the_menu_and_turns_with_the_shortcut() {
    let (bench, _) = writing();
    write(&bench, "vật tư điện");
    bench.act(Act::DocText, "case=upper");
    assert_eq!(words(&bench), "vật tư điện");
    bench.act(Act::SelectAll, "");
    let turned = [0, 1, 2].map(|_| {
        assert!(key(&bench, Key::F3, false, true));
        words(&bench)
    });
    assert_eq!(turned, ["VẬT TƯ ĐIỆN", "vật tư điện", "Vật Tư Điện"]);
    bench.act(Act::Undo, "");
    assert_eq!(words(&bench), "vật tư điện");
    assert_eq!(rows(&bench, Popup::DocCase).len(), 5);
}

#[test]
fn list_looks_are_ticked_and_levels_move() {
    let (bench, _) = writing();
    write(&bench, "một");
    bench.act(Act::DocText, "number=upper-roman");
    assert_eq!(ticked(&bench, Popup::Numbers), ["I. II. III."]);
    bench.act(Act::DocText, "number=multi-legal");
    assert_eq!(ticked(&bench, Popup::DocLevels), ["1.  1.1.  1.1.1.  (văn bản pháp lý)"]);
    bench.act(Act::DocText, "level=down");
    key(&bench, Key::Return, false, false);
    write(&bench, "hai");
    bench.act(Act::DocText, "level=down");
    assert_eq!(first(&bench)["content"].as_array().unwrap().len(), 1);
    bench.act(Act::DocText, "level=up");
    assert_eq!(first(&bench)["content"].as_array().unwrap().len(), 2);
}

#[test]
fn borders_shading_and_paging_are_kept_with_the_paragraph() {
    let (bench, id) = writing();
    write(&bench, "ghi chú");
    bench.act(Act::DocText, "border=top,bottom");
    assert_eq!(ticked(&bench, Popup::DocBorders), ["Viền trên và dưới"]);
    assert_eq!((&first(&bench)["attrs"]["borderColor"], &first(&bench)["attrs"]["borderWidth"]), (&json!("#334155"), &json!(1)));
    bench.act(Act::DocText, "frame");
    pick(&bench, 1, 2);
    submit(&bench, &["", "", "3", "#112233", "#eeeeee"]);
    let attrs = first(&bench)["attrs"].clone();
    assert_eq!((&attrs["borderStyle"], &attrs["borderWidth"], &attrs["shading"]), (&json!("dashed"), &json!(3), &json!("#eeeeee")));
    bench.act(Act::ParagraphSetting, "keepNext=!");
    assert_eq!(ticked(&bench, Popup::DocKeep), ["Giữ với đoạn sau"]);
    bench.act(Act::DocText, "border=");
    assert!(first(&bench)["attrs"].get("borderSides").is_none_or(Value::is_null));
    bench.act(Act::SelectAll, "");
    bench.act(Act::DocShade, "#ffff00");
    assert_eq!(first(&bench)["content"][0]["marks"][0]["attrs"]["backgroundColor"], "#ffff00");
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).paragraph_setting("keepNext"), json!(true));
}

#[test]
fn styles_are_made_edited_and_dropped() {
    let (bench, _) = writing();
    write(&bench, "đoạn");
    bench.act(Act::DocText, "style-new");
    submit(&bench, &["Arial", "15", "1.5, 6, 12", "#aa0000", "", "", "", "Ghi chú riêng"]);
    let id = first(&bench)["attrs"]["styleId"].as_str().unwrap().to_owned();
    let style = json_of(&bench)["page"]["styles"][&id].clone();
    assert_eq!((&style["name"], &style["size"], &style["line"], &style["custom"]), (&json!("Ghi chú riêng"), &json!(15), &json!(1.5), &json!(true)));
    assert_eq!(ticked(&bench, Popup::BlockStyle), ["Ghi chú riêng"]);
    bench.act(Act::DocText, "style-edit");
    submit(&bench, &["Arial", "200"]);
    assert_ne!(bench.app.editor().get_ask_error(), "");
    submit(&bench, &["Arial", "18"]);
    assert_eq!(json_of(&bench)["page"]["styles"][&id]["size"], 18);
    bench.act(Act::DocText, &format!("style-drop={id}"));
    assert_eq!(rows(&bench, Popup::BlockStyle).len(), 11);
}

#[test]
fn a_heading_style_follows_the_chosen_paragraph() {
    let (bench, _) = writing();
    write(&bench, "đề mục");
    bench.act(Act::BlockStyle, "h1");
    bench.act(Act::SelectAll, "");
    bench.act(Act::DocShade, "");
    bench.act(Act::Italic, "");
    bench.act(Act::DocText, "style-update");
    assert_eq!(json_of(&bench)["page"]["styles"]["h1"]["italic"], true);
}

#[test]
fn paragraphs_are_sorted_from_the_form() {
    let (bench, _) = writing();
    write(&bench, "c\na\nb");
    bench.act(Act::SelectAll, "");
    bench.act(Act::DocText, "sort");
    submit(&bench, &[]);
    assert_eq!(words(&bench), "a\nb\nc");
    bench.act(Act::SelectAll, "");
    bench.act(Act::DocText, "sort");
    pick(&bench, 0, 1);
    submit(&bench, &[]);
    assert_eq!(words(&bench), "c\nb\na");
}

#[test]
fn hyphens_languages_margins_and_palettes_reach_the_page() {
    let (bench, _) = writing();
    write(&bench, "chữ");
    bench.act(Act::DocText, "hyphen=auto");
    assert_eq!(ticked(&bench, Popup::DocHyphens), ["Tự động"]);
    bench.act(Act::DocText, "hyphen-here");
    bench.act(Act::DocText, "hyphens");
    pick(&bench, 1, 1);
    submit(&bench, &[]);
    assert_eq!(words(&bench), "chữ");
    assert_eq!(ticked(&bench, Popup::DocLanguages), ["Tiếng Việt", "Theo ngôn ngữ tài liệu"]);
    bench.act(Act::PageSetting, "language=en");
    bench.act(Act::ParagraphSetting, "proofLang=fr");
    assert_eq!(ticked(&bench, Popup::DocLanguages), ["Tiếng Anh", "Tiếng Pháp"]);
    bench.act(Act::Margins, "mirrored");
    let page = json_of(&bench)["page"].clone();
    assert_eq!((&page["mirrorMargins"], page["margins"]["left"].as_f64()), (&json!(true), Some(120.0)));
    bench.act(Act::Margins, "0");
    assert_eq!(json_of(&bench)["page"]["mirrorMargins"], false);
    bench.act(Act::DocText, "colors");
    submit(&bench, &["#111111, #222222", "#333333, #444444, #555555, #666666", "#777777"]);
    bench.act(Act::DocText, "fonts");
    submit(&bench, &["Georgia", "Verdana"]);
    let page = json_of(&bench)["page"].clone();
    assert_eq!((&page["styles"]["h2"]["color"], &page["styles"]["h1"]["font"], &page["fontFamily"]), (&json!("#444444"), &json!("Georgia"), &json!("Verdana")));
}

#[test]
fn autocorrect_runs_while_typing_and_undoes_alone() {
    let (bench, _) = writing();
    bench.act(Act::DocText, "autocorrect");
    submit(&bench, &["", "cty", "Công ty"]);
    type_letters(&bench, "A cty ");
    assert_eq!(words(&bench), "A Công ty ");
    bench.act(Act::Undo, "");
    assert_eq!(words(&bench), "A cty ");
    bench.act(Act::DocText, "autocorrect");
    pick(&bench, 0, 0);
    submit(&bench, &[]);
    bench.act(Act::SelectAll, "");
    type_letters(&bench, "cty ");
    assert_eq!(words(&bench), "cty ");
}

#[test]
fn views_marks_and_shortcuts_open_from_the_ribbon() {
    let (bench, _) = writing();
    write(&bench, "chữ");
    let mode = || bench.app.with_writing(|writing| writing.view.mode()).unwrap();
    for (name, wanted, paged) in [("web", ViewMode::Web, false), ("draft", ViewMode::Draft, false), ("many", ViewMode::Side, false), ("one", ViewMode::Pages, true)] {
        bench.act(Act::DocView, name);
        assert_eq!((mode(), bench.app.docs().get_paged()), (wanted, paged));
    }
    assert!(bench.app.docs().invoke_key("n".into(), true, false, true));
    assert_eq!((mode(), ticked(&bench, Popup::DocViews)), (ViewMode::Draft, vec!["Bản nháp".to_owned()]));
    bench.act(Act::DocSigns, "");
    assert!(bench.app.editor().get_tools().signs);
    assert!(bench.app.docs().invoke_key("/".into(), true, false, false));
    assert_eq!(bench.app.editor().get_popup(), Popup::DocShortcuts);
    assert!(rows(&bench, Popup::DocShortcuts).len() > 30);
}
