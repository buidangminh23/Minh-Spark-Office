use super::mergefinish::Batch;
use super::tests::{submit, words, write, writing};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, Popup};
use office_core::Scope;
use office_doc::Answers;
use slint::Model;

const PEOPLE: &str = "Họ và tên;Danh xưng;Email;Tỉnh;Hạng\nNguyễn Văn A;Ông;a@example.com;Hà Nội;1\nTrần Thị B;Bà;;Huế;2\nLê Văn C;Ông;c@example.com;Đà Nẵng;3\n";

fn listed() -> Bench {
    let (bench, _) = writing();
    bench.app.take_list("khach.csv".to_owned(), PEOPLE.as_bytes().to_vec(), false);
    bench
}

fn choose(bench: &Bench, field: usize, picked: i32) {
    let fields = bench.app.editor().get_fields();
    let mut row = fields.row_data(field).unwrap();
    row.picked = picked;
    fields.set_row_data(field, row);
}

fn pane(bench: &Bench) -> Vec<(String, bool)> {
    bench.app.docs().get_pane_rows().iter().map(|row| (row.label.to_string(), row.faded)).collect()
}

fn batch(bench: &Bench) -> Batch {
    bench.app.merge_batch(Answers::default()).unwrap()
}

fn compose(bench: &Bench) {
    bench.act(Act::DocMail, "greeting");
    bench.app.editor().invoke_answer(true);
    write(bench, " hạng ");
    bench.act(Act::DocMail, "field-4");
    bench.act(Act::DocMail, "rule-if");
    choose(bench, 0, 3);
    submit(bench, &[]);
    submit(bench, &["Huế", " (cố đô)", ""]);
    bench.act(Act::DocMail, "rule-skipif");
    choose(bench, 0, 4);
    submit(bench, &[]);
    submit(bench, &["3"]);
}

#[test]
fn a_list_fields_and_rules_become_finished_copies() {
    let bench = listed();
    let first = bench.app.desk.current.borrow().clone();
    assert_eq!(pane(&bench).len(), 3);
    bench.act(Act::DocMail, "kind-letters");
    compose(&bench);
    bench.act(Act::DocMail, "finish-new");
    assert_ne!(*bench.app.desk.current.borrow(), first);
    let text = words(&bench);
    assert!(text.contains("Kính gửi Ông Nguyễn Văn A, hạng 1") && text.contains("Kính gửi Bà Trần Thị B, hạng 2 (cố đô)"), "{text}");
    assert!(!text.contains("Lê Văn C") && !text.contains('«'), "{text}");
    assert!(bench.app.page_setting("mergeType").is_null());
    assert!(bench.app.with_tab(|tab| tab.meta.name.contains("đã trộn (2)")).unwrap());
    let kept = bench.core.list_files(&Scope::Drafts).unwrap();
    assert!(kept.iter().any(|file| file.name.contains("đã trộn (2)")));
}

#[test]
fn every_copy_becomes_its_own_file_and_nothing_is_overwritten() {
    let bench = listed();
    compose(&bench);
    let folder = bench.folder.path().join("ban-tron");
    std::fs::create_dir(&folder).unwrap();
    bench.app.save_copies(batch(&bench), folder.clone(), "");
    bench.app.save_copies(batch(&bench), folder.clone(), "");
    let mut names: Vec<String> = std::fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    assert_eq!(names, ["001 - Nguyễn Văn A (2).docx", "001 - Nguyễn Văn A.docx", "002 - Trần Thị B (2).docx", "002 - Trần Thị B.docx"]);
    assert!(std::fs::read(folder.join(&names[1])).unwrap().starts_with(b"PK"));
}

#[test]
fn the_list_is_filtered_sorted_edited_and_searched() {
    let bench = listed();
    bench.act(Act::DocMail, "filter");
    choose(&bench, 0, 4);
    choose(&bench, 1, 3);
    submit(&bench, &[]);
    submit(&bench, &["1"]);
    assert_eq!(pane(&bench).iter().map(|row| row.1).collect::<Vec<_>>(), [true, false, false]);
    bench.act(Act::DocMail, "all-on");
    bench.act(Act::DocMail, "sort");
    choose(&bench, 0, 3);
    submit(&bench, &[]);
    assert!(pane(&bench)[0].0.starts_with("Lê Văn C"));
    bench.act(Act::DocMail, "person-new");
    submit(&bench, &["", "", "", "", ""]);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    submit(&bench, &["Phạm Thị D", "Bà", "", "", ""]);
    assert_eq!(pane(&bench).len(), 4);
    bench.act(Act::DocMail, "find");
    submit(&bench, &["khong co ai"]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    submit(&bench, &["pham thi"]);
    assert_eq!(pane(&bench).len(), 1);
    bench.app.docs().invoke_pane_pick("3".into(), 0.0, 0.0);
    assert_eq!(bench.app.with_merge(|merge| merge.shown).unwrap(), Some(3));
}

#[test]
fn people_are_left_out_from_the_pane_and_records_step() {
    let bench = listed();
    bench.app.docs().invoke_pane_pick("0".into(), 5.0, 5.0);
    assert_eq!(bench.app.editor().get_popup(), Popup::OnRecipient);
    bench.act(Act::DocMail, "picked-toggle");
    assert!(pane(&bench)[0].1);
    let shown = || bench.app.with_merge(|merge| merge.shown).unwrap();
    bench.act(Act::DocMail, "preview");
    assert_eq!(shown(), Some(0));
    bench.act(Act::DocMail, "go-last");
    bench.act(Act::DocMail, "go-next");
    assert_eq!(shown(), Some(1));
    bench.act(Act::DocMail, "go-first");
    bench.act(Act::DocMail, "preview");
    assert_eq!(shown(), None);
}

#[test]
fn problems_are_listed_before_merging() {
    let bench = listed();
    bench.act(Act::DocMail, "kind-emails");
    bench.act(Act::DocMail, "field-0");
    bench.act(Act::DocMail, "check");
    let rows = pane(&bench);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].0, "Thiếu địa chỉ email");
}

#[test]
fn mail_drafts_wait_for_a_click() {
    let bench = listed();
    compose(&bench);
    bench.act(Act::DocMail, "finish-mail");
    submit(&bench, &["", "", "Chào «Họ và tên»", "1-3"]);
    assert_eq!(pane(&bench), [("a@example.com".to_owned(), false)]);
    let link = bench.app.with_merge(|merge| merge.drafts[0].link.clone()).unwrap();
    assert!(link.starts_with("mailto:a%40example.com?subject=Ch%C3%A0o%20Nguy") && link.contains("h%E1%BA%A1ng%201"), "{link}");
    assert_eq!(bench.app.page_setting("mergeEmail")["to"], "Email");
}

#[test]
fn questions_are_asked_once_and_fill_every_copy() {
    let bench = listed();
    bench.act(Act::DocMail, "rule-fillin");
    submit(&bench, &["Ngày họp", "thứ hai"]);
    bench.act(Act::DocMail, "finish-new");
    submit(&bench, &["thứ sáu"]);
    assert_eq!(words(&bench).matches("thứ sáu").count(), 3);
}

#[test]
fn a_document_without_fields_asks_first() {
    let bench = listed();
    write(&bench, "Thông báo");
    let first = bench.app.desk.current.borrow().clone();
    bench.act(Act::DocMail, "finish-new");
    assert_eq!((bench.app.editor().get_ask(), bench.app.desk.current.borrow().clone()), (Ask::Form, first));
    submit(&bench, &[]);
    assert_eq!(words(&bench).matches("Thông báo").count(), 3);
}

#[test]
fn labels_merge_one_person_into_each_cell() {
    let bench = listed();
    bench.act(Act::DocMail, "kind-labels");
    choose(&bench, 1, 6);
    submit(&bench, &[]);
    assert_eq!(bench.app.page_text("mergeType", ""), "labels");
    bench.act(Act::DocMail, "relabel");
    bench.act(Act::DocMail, "finish-new");
    let text = words(&bench);
    assert!(["Ông Nguyễn Văn A", "Bà Trần Thị B", "Ông Lê Văn C"].iter().all(|name| text.matches(name).count() == 1), "{text}");
}

#[test]
fn envelopes_merge_with_the_address_block() {
    let bench = listed();
    bench.act(Act::DocMail, "kind-envelopes");
    submit(&bench, &["", "Công ty A"]);
    bench.act(Act::DocMail, "finish-new");
    let text = words(&bench);
    assert!(text.matches("Công ty A").count() == 3 && text.contains("Bà Trần Thị B"), "{text}");
}

#[test]
fn a_spreadsheet_of_the_user_is_a_list() {
    let (bench, doc) = writing();
    let sheet = serde_json::json!({ "sheetOrder": ["s"], "sheets": { "s": { "id": "s", "name": "Khách", "cellData": { "0": { "0": { "v": "Tên", "t": 1 } }, "1": { "0": { "v": "Nguyễn Văn A", "t": 1 } } } } } });
    bench.app.take_list("Khách".to_owned(), serde_json::json!({ "kind": "sheet", "workbook": sheet }).to_string().into_bytes(), true);
    assert_eq!(pane(&bench), [("Nguyễn Văn A".to_owned(), false)]);
    bench.act(Act::DocMail, "list-own");
    assert_eq!(pane(&bench), [("Báo giá.xlsx".to_owned(), false)]);
    bench.app.docs().invoke_pane_pick("0".into(), 0.0, 0.0);
    if bench.app.editor().get_ask() == Ask::Form {
        submit(&bench, &[]);
    }
    assert!(bench.app.with_merge(|merge| merge.list.as_ref().is_some_and(|list| list.rows.len() > 1)).unwrap());
    assert_eq!(*bench.app.desk.current.borrow(), doc);
}

#[test]
fn every_merge_menu_has_rows_and_asks_for_a_list_first() {
    let (bench, _) = writing();
    let rows = |popup| {
        bench.app.fill_popup(popup);
        bench.app.desk.rows.row_count()
    };
    assert_eq!([Popup::MergeEdit, Popup::MergeFields, Popup::MergeMatch, Popup::MergeFinish].map(rows), [1; 4]);
    bench.app.take_list("khach.csv".to_owned(), PEOPLE.as_bytes().to_vec(), false);
    assert_eq!([Popup::MergeKinds, Popup::MergeLists, Popup::MergeFields, Popup::MergeMatch, Popup::MergeFinish].map(rows), [5, 2, 5, 15, 5]);
}
