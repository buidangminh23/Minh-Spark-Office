use super::tests::{key, words, write, writing};
use crate::sheet::tests::Bench;
use crate::{Act, Popup};
use slint::platform::Key;
use slint::Model;

fn rows(bench: &Bench) -> Vec<(String, String)> {
    let shown = bench.app.docs().get_pane_rows();
    shown.iter().filter(|row| !row.title).map(|row| (row.detail.to_string(), row.label.to_string())).collect()
}

fn menu(bench: &Bench) -> Vec<String> {
    bench.app.fill_popup(Popup::OnFault);
    bench.app.editor().get_rows().iter().map(|row| row.label.to_string()).collect()
}

#[test]
fn mistakes_are_listed_fixed_and_skipped() {
    let (bench, _) = writing();
    write(&bench, "Phòng sử lý  hồ sơ kỉ niệm.");
    bench.act(Act::DocReview, "faults");
    assert_eq!(rows(&bench).len(), 3);
    assert_eq!(rows(&bench)[0].1, "“sử·lý” → “xử·lý”");
    bench.app.doc_pane_pick("0", (0.0, 0.0));
    assert_eq!(menu(&bench), ["Sửa thành “xử·lý”", "Bỏ qua mọi chỗ giống thế này"]);
    bench.act(Act::DocReview, "fault-fix");
    assert_eq!(words(&bench), "Phòng xử lý  hồ sơ kỉ niệm.");
    let skipped = bench.app.docs().get_pane_rows().iter().find(|row| row.label.contains("kỉ")).unwrap().value;
    bench.app.doc_pane_pick(&skipped, (0.0, 0.0));
    bench.act(Act::DocReview, "fault-skip");
    assert_eq!(rows(&bench).len(), 1);
    bench.act(Act::DocReview, "faults-all");
    assert_eq!((words(&bench).as_str(), rows(&bench).len()), ("Phòng xử lý hồ sơ kỉ niệm.", 0));
    bench.act(Act::Undo, "");
    assert_eq!(words(&bench), "Phòng xử lý  hồ sơ kỉ niệm.");
}

#[test]
fn a_picked_difference_leads_to_its_paragraph() {
    let (bench, _) = writing();
    write(&bench, "Một");
    key(&bench, Key::Return, false, false);
    write(&bench, "Hai mới");
    bench.app.compare_file("cũ.txt".into(), "Một\nHai cũ".into());
    assert_eq!(rows(&bench), [("Đã bỏ khỏi bản này".to_owned(), "cũ".to_owned()), ("Có thêm trong bản này".to_owned(), "mới".to_owned())]);
    bench.app.doc_pane_pick("1", (0.0, 0.0));
    assert_eq!(bench.app.with_writing(|writing| writing.document.selection().head.path.clone()), Some(vec![1]));
    bench.app.compare_file("trang.html".into(), "<html><head><title>x</title></head><body><p>Một</p><p>Hai mới</p></body></html>".into());
    assert!(rows(&bench).is_empty() && bench.app.docs().get_pane_empty() == "Hai bản giống nhau.");
}

#[test]
fn barriers_open_in_the_side_pane() {
    let (bench, _) = writing();
    write(&bench, "Chữ");
    bench.act(Act::DocReview, "barriers");
    assert!(rows(&bench).is_empty());
    bench.act(Act::InsertTable, "2x2");
    bench.act(Act::DeleteRow, "");
    assert!(rows(&bench).iter().all(|row| row.0.starts_with("Cảnh báo")));
}
