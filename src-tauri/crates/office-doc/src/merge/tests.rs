use super::render::Answers;
use super::*;
use crate::document::{Document, Opened};
use crate::node::{Kind, Node};
use serde_json::json;

const PEOPLE: [[&str; 9]; 4] = [
    ["Danh xưng", "Họ và tên", "Công ty", "Địa chỉ", "Quận", "Tỉnh", "Quốc gia", "Email", "Số tiền"],
    ["Ông", "Nguyễn Văn A", "Cty X", "Số 1 Tràng Tiền", "Hoàn Kiếm", "Hà Nội", "Việt Nam", "a@x.vn", "1.200.000"],
    ["Bà", "Trần Thị B", "", "10 Main St", "", "Sydney", "Australia", "sai-email", "900"],
    ["", "", "", "", "", "", "", "c@x.vn", "0"],
];

fn people() -> Recipients {
    Recipients::new(PEOPLE.iter().map(|row| row.iter().map(|cell| (*cell).to_owned()).collect()).collect())
}

fn table(rows: &[&[&str]]) -> Recipients {
    Recipients::new(rows.iter().map(|row| row.iter().map(|cell| (*cell).to_owned()).collect()).collect())
}

fn open(content: &Json) -> Document {
    match Document::open(&serde_json::to_vec(content).unwrap()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

fn doc(content: Json) -> Document {
    open(&json!({ "kind": "doc", "json": { "type": "doc", "content": [{ "type": "paragraph", "content": content }] } }))
}

fn field(name: &str) -> Json {
    json!({ "type": "mergeField", "attrs": { "name": name } })
}

fn block(kind: &str, options: Json) -> Json {
    json!({ "type": "mergeBlock", "attrs": { "kind": kind, "options": options.to_string() } })
}

fn text(words: &str) -> Json {
    json!({ "type": "text", "text": words })
}

fn words(node: &Node) -> String {
    node.inline().map(|inline| inline.text.clone()).unwrap_or_default() + &node.children().iter().map(|child| words(child)).collect::<String>()
}

fn all_words(document: &Document) -> String {
    document.blocks().iter().map(|node| words(node)).collect()
}

fn rendered(document: &Document, list: &Recipients) -> Vec<String> {
    document.merge_copies(list, &Answers::new()).iter().map(|copy| all_words(&document.copy_document(copy))).collect()
}

fn mapped(list: &Recipients, field: StdField) -> &str {
    list.map[field as usize].map_or("", |column| &list.headers[column])
}

fn condition(field: &str, op: Comparison, value: &str) -> Condition {
    Condition { field: field.into(), op, value: value.into() }
}

#[test]
fn guessing_matches_vietnamese_headers() {
    let list = people();
    assert_eq!(mapped(&list, StdField::FullName), "Họ và tên");
    assert_eq!(mapped(&list, StdField::Title), "Danh xưng");
    assert_eq!(mapped(&list, StdField::Email), "Email");
    assert_eq!(mapped(&list, StdField::District), "Quận");
    let list = table(&[&["Tên công ty", "Địa chỉ email của khách", "Quan hệ", "Phường/Xã", "Chức danh"], &["a", "b", "c", "d", "e"]]);
    assert_eq!(mapped(&list, StdField::Company), "Tên công ty");
    assert_eq!(mapped(&list, StdField::Email), "Địa chỉ email của khách");
    assert_eq!(mapped(&list, StdField::Address2), "Phường/Xã");
    assert_eq!([mapped(&list, StdField::District), mapped(&list, StdField::Title), mapped(&list, StdField::FullName)], ["", "", ""]);
}

#[test]
fn records_drop_blank_rows_and_columns_and_name_the_rest() {
    let list = table(&[&["", "", ""], &[" Tên ", "", "Tên", ""], &["", ""], &["A", "", "B", "", "C"]]);
    assert_eq!(list.headers, ["Tên", "Tên (2)", "Cột 5"]);
    assert_eq!(list.rows, [["A", "B", "C"]]);
}

#[test]
fn the_address_hides_the_home_country_and_keeps_foreign_ones() {
    let list = people();
    assert_eq!(address_lines(&list, 0, &Address::default()), ["Ông Nguyễn Văn A", "Cty X", "Số 1 Tràng Tiền", "Hoàn Kiếm, Hà Nội"]);
    assert_eq!(address_lines(&list, 1, &Address::default()), ["Bà Trần Thị B", "10 Main St", "Sydney", "Australia"]);
}

#[test]
fn the_greeting_falls_back_when_the_record_has_no_name() {
    let list = people();
    assert_eq!(greeting_line(&list, 0, &Greeting::default()), "Kính gửi Ông Nguyễn Văn A,");
    assert_eq!(greeting_line(&list, 2, &Greeting::default()), "Kính gửi Quý khách,");
    let short = Greeting { name: "title-first".into(), opening: "Chào".into(), ending: "!".into(), ..Greeting::default() };
    assert_eq!(greeting_line(&list, 1, &short), "Chào Bà B!");
    let split = table(&[&["Giới tính", "Họ", "Tên"], &["Nữ", "Lê Thị", "C"]]);
    assert_eq!(greeting_line(&split, 0, &Greeting::default()), "Kính gửi Bà Lê Thị C,");
}

#[test]
fn conditions_compare_numbers_dates_and_folded_words() {
    let list = people();
    let holds = |field: &str, op, value: &str, row| condition(field, op, value).holds(&list, Some(row));
    assert!(holds("Số tiền", Comparison::More, "1000000", 0));
    assert!(!holds("Số tiền", Comparison::More, "1000000", 1));
    assert!(holds("Công ty", Comparison::Empty, "", 1));
    assert!(holds("Tỉnh", Comparison::Contains, "ha noi", 0));
    let compared = |left: &str, op, right: &str| condition("x", op, right).holds(&table(&[&["x"], &[left]]), Some(0));
    assert!(compared("5/3/2026", Comparison::Less, "2026-03-06"));
    assert!(compared("31/02/2026", Comparison::Different, "3/3/2026"));
    assert!(compared("1.500 đ", Comparison::Equal, "1500"));
    assert!(compared("1,5", Comparison::Equal, "1.5"));
    assert!(compared("$1,234.50", Comparison::Equal, "1234,5"));
    assert!(compared("45%", Comparison::AtLeast, "45"));
    assert!(compared("HÀ NỘI", Comparison::Equal, "ha-noi"));
    assert!(compared("infinity", Comparison::Different, "inf"));
}

#[test]
fn copies_follow_if_and_skip_rules_and_excluded_records() {
    let rule = json!({ "field": "Số tiền", "op": "gt", "value": "1000", "then": "VIP", "otherwise": "Thường" });
    let document = doc(json!([field("Họ và tên"), text(" "), block("if", rule), block("skipif", json!({ "field": "Họ và tên", "op": "empty", "value": "" }))]));
    let mut list = people();
    assert_eq!(rendered(&document, &list), ["Nguyễn Văn A VIP", "Trần Thị B Thường"]);
    list.toggle(0);
    assert_eq!(rendered(&document, &list), ["Trần Thị B Thường"]);
    list.toggle(2);
    assert_eq!(list.active(), [1]);
}

#[test]
fn the_next_record_packs_several_records_into_one_copy() {
    let document = doc(json!([field("Email"), block("next", json!({})), field("Email")]));
    assert_eq!(rendered(&document, &people()), ["a@x.vnsai-email", "c@x.vn"]);
    assert_eq!(document.merge_preview(&people(), 1), ["sai-email", "", "c@x.vn"]);
}

#[test]
fn the_address_block_breaks_its_lines_and_keeps_the_marks() {
    let bold = json!({ "type": "mergeBlock", "attrs": { "kind": "address", "options": "{}" }, "marks": [{ "type": "bold" }] });
    let document = doc(json!([bold]));
    let copy = document.copy_document(&document.merge_copies(&people(), &Answers::new())[0]);
    assert_eq!(all_words(&copy), "Ông Nguyễn Văn A\nCty X\nSố 1 Tràng Tiền\nHoàn Kiếm, Hà Nội");
    let content: Json = serde_json::from_slice(&copy.bytes().unwrap()).unwrap();
    let pieces = &content["json"]["content"][0]["content"];
    assert_eq!(pieces[0], json!({ "type": "text", "text": "Ông Nguyễn Văn A", "marks": [{ "type": "bold" }] }));
    assert_eq!(pieces[1], json!({ "type": "hardBreak" }));
}

#[test]
fn numbers_and_answers_fill_every_copy() {
    let question = json!({ "prompt": "Ngày họp?", "value": "mai" });
    let document = doc(json!([block("recnum", json!({})), text("/"), block("seqnum", json!({})), text(" "), block("fillin", question.clone()), block("fillin", question)]));
    let mut list = people();
    list.toggle(0);
    assert_eq!(rendered(&document, &list), ["2/1 maimai", "3/2 maimai"]);
    assert_eq!(document.merge_questions(), [("Ngày họp?".to_owned(), "mai".to_owned())]);
    let answers = Answers::from([("Ngày họp?".to_owned(), "thứ Hai".to_owned())]);
    let copies = document.merge_copies(&list, &answers);
    assert_eq!(all_words(&document.copy_document(&copies[0])), "2/1 thứ Haithứ Hai");
}

#[test]
fn checking_reports_unknown_fields_empty_data_and_wrong_mail() {
    let document = doc(json!([field("Không có"), field("Công ty"), block("skipif", json!({ "field": "Mất", "op": "eq", "value": "1" })), block("address", json!({}))]));
    let mut list = people();
    let mail = list.map[StdField::Email as usize];
    let found = document.merge_troubles(&list, Some(mail));
    assert_eq!(found[..2], [Trouble::UnknownField("Không có".into()), Trouble::UnknownRuleField("Mất".into())]);
    assert!(found.contains(&Trouble::Missing(1, vec!["Công ty".into()])));
    assert!(found.contains(&Trouble::WrongMail(1, "sai-email".into())));
    assert!(document.merge_troubles(&list, Some(None)).contains(&Trouble::NoMail(0)));
    list.include_all(false);
    list.map = FieldMap::default();
    assert_eq!(document.merge_troubles(&list, None)[2..], [Trouble::Unmapped("Khối địa chỉ".into()), Trouble::NobodyPicked]);
}

#[test]
fn finding_ignores_accents() {
    let list = people();
    assert_eq!(list.find("tran thi", None), [1]);
    assert_eq!(list.find("x.vn", list.column("Email")), [0, 2]);
    assert!(list.find(" ", None).is_empty());
}

#[test]
fn the_list_is_sorted_filtered_and_cleared_of_repeats() {
    let mut list = table(&[&["Tên", "Số"], &["Đức", "10"], &["an", "9"], &["Ân", "2"], &["ĐỨC", "10"]]);
    list.exclude_repeated();
    assert_eq!(list.active(), [0, 1, 2]);
    list.sort_by(1);
    assert_eq!(list.rows.iter().map(|row| row[0].as_str()).collect::<Vec<_>>(), ["Ân", "an", "Đức", "ĐỨC"]);
    assert_eq!(list.active(), [0, 1, 2]);
    list.keep_only(&condition("Số", Comparison::AtLeast, "9"));
    assert_eq!(list.active(), [1, 2, 3]);
}

#[test]
fn the_finished_file_forgets_the_plan_and_numbers_its_own_lists() {
    let list = json!({ "type": "orderedList", "attrs": { "series": "s1" }, "content": [{ "type": "listItem", "content": [{ "type": "paragraph", "content": [field("Họ và tên")] }] }] });
    let content = json!({ "kind": "doc", "json": { "type": "doc", "content": [list] }, "page": { "size": "A5", "mergeType": "letters", "mergeEmail": { "to": "Email" } }, "comments": [], "extra": 1 });
    let document = open(&content);
    let file = |breaks| serde_json::from_slice::<Json>(&document.merged_file(document.merge_copies(&people(), &Answers::new()), breaks).unwrap()).unwrap();
    let made = file(true);
    assert_eq!(made["page"], json!({ "size": "A5" }));
    assert!(made.get("extra").is_none() && made.get("comments").is_none());
    let blocks = made["json"]["content"].as_array().unwrap();
    assert_eq!(blocks.iter().map(|block| block["type"].as_str().unwrap()).collect::<Vec<_>>(), ["orderedList", "pageBreak", "orderedList", "pageBreak", "orderedList"]);
    assert_eq!([&blocks[0]["attrs"]["series"], &blocks[4]["attrs"]["series"]], ["1-s1", "3-s1"]);
    assert_eq!(file(false)["json"]["content"].as_array().unwrap().len(), 3);
    let own: Json = serde_json::from_slice(&document.copy_document(&document.merge_copies(&people(), &Answers::new())[0]).bytes().unwrap()).unwrap();
    assert_eq!((&own["extra"], &own["page"]), (&json!(1), &json!({ "size": "A5" })));
    assert_eq!(own["json"]["content"][0]["attrs"]["series"], "s1");
}

#[test]
fn the_first_label_is_copied_to_every_label() {
    let cell = |content: Json| json!({ "type": "tableCell", "content": [{ "type": "paragraph", "content": content }] });
    let row = |cells: Json| json!({ "type": "tableRow", "content": cells });
    let grid = json!({ "type": "table", "content": [row(json!([cell(json!([field("Họ và tên")])), cell(json!([]))])), row(json!([cell(json!([])), cell(json!([]))]))] });
    let mut document = open(&json!({ "kind": "doc", "json": { "type": "doc", "content": [grid] } }));
    assert!(document.update_labels());
    assert!(document.update_labels());
    assert_eq!(rendered(&document, &people()), ["Nguyễn Văn ATrần Thị B"]);
    assert_eq!(document.blocks()[0].kind, Kind::Table);
    document.undo();
    document.undo();
    assert_eq!(rendered(&document, &people()).len(), 3);
    assert!(!doc(json!([])).update_labels());
}

#[test]
fn a_form_takes_the_place_of_the_document_in_one_step() {
    let mut document = open(&json!({ "kind": "doc", "json": { "type": "doc", "content": [{ "type": "paragraph", "content": [text("cũ")] }] }, "page": { "size": "A4", "styles": { "x": 1 } } }));
    document.become_merge_form(open(&json!({ "kind": "doc", "json": { "type": "doc", "content": [{ "type": "paragraph", "content": [block("address", json!({}))] }] }, "page": { "size": "DL", "mergeType": "envelopes" } })));
    assert_eq!(document.page().json("size"), Some(json!("DL")));
    assert_eq!(document.page().json("styles"), Some(json!({ "x": 1 })));
    assert_eq!(MergeKind::parse(&document.page().text("mergeType").unwrap()), MergeKind::Envelopes);
    assert!(document.has_merge_content());
    document.undo();
    assert_eq!(all_words(&document), "cũ");
    assert_eq!(document.page().json("size"), Some(json!("A4")));
}

#[test]
fn mail_links_are_escaped_and_kept_short() {
    let list = people();
    assert_eq!(filled("Gửi «Họ và tên» «?» «»", &list, Some(0)), "Gửi Nguyễn Văn A  «»");
    assert_eq!(mail_link(("a@x.vn", ""), "Thư mời", "Xin & chào"), "mailto:a%40x.vn?subject=Th%C6%B0%20m%E1%BB%9Di&body=Xin%20%26%20ch%C3%A0o");
    let long = mail_link(("a@x.vn", "b@x.vn"), "x", &"ế".repeat(5000));
    assert!(long.len() <= 1800 && long.contains("&cc=b%40x.vn") && long.ends_with("%E2%80%A6"));
}

#[test]
fn the_page_shows_the_values_and_the_marker_and_goes_back() {
    let mut fonts = office_paint::Fonts::new();
    let mut document = doc(json!([text("Gửi "), block("address", json!({})), text(" «"), field("Email")]));
    let mut view = crate::View::new(&document, &mut fonts, "");
    let height = |view: &crate::View| view.slots[0].measure.units[0].height;
    let shown = |view: &crate::View| view.slots[0].labels.words.iter().map(|entry| entry.2.clone()).collect::<Vec<_>>();
    let usual = height(&view);
    view.show_merge(Some(document.merge_preview(&people(), 0)), false);
    view.refresh(&document, &mut fonts);
    assert_eq!(shown(&view), ["Ông Nguyễn Văn A\nCty X\nSố 1 Tràng Tiền\nHoàn Kiếm, Hà Nội", "a@x.vn"]);
    assert!(height(&view) > 3.0 * usual);
    document.type_text("X");
    view.refresh(&document, &mut fonts);
    assert_eq!(shown(&view).len(), 2);
    view.show_merge(None, true);
    view.refresh(&document, &mut fonts);
    assert_eq!(height(&view), usual);
    assert_eq!(view.slots[0].labels.merge, crate::ledger::MergeLook::Lit);
    view.show_merge(None, false);
    view.refresh(&document, &mut fonts);
    assert!(view.slots[0].labels.is_empty());
}
