use super::tests::{key, stored, submit, words, write, writing};
use crate::sheet::tests::Bench;
use crate::{Act, Popup};
use office_doc::{ChangeKind, Guard, Motion};
use slint::platform::Key;
use slint::Model;

fn review(bench: &Bench, value: &str) {
    bench.act(Act::DocReview, value);
}

fn labels(bench: &Bench, popup: Popup) -> Vec<(String, bool)> {
    bench.app.fill_popup(popup);
    bench.app.editor().get_rows().iter().map(|row| (row.label.to_string(), row.on)).collect()
}

fn pane(bench: &Bench) -> Vec<String> {
    bench.app.docs().get_pane_rows().iter().map(|row| row.label.to_string()).collect()
}

#[test]
fn changes_are_recorded_listed_and_settled() {
    let (bench, id) = writing();
    write(&bench, "Một hai");
    assert!(bench.app.docs().invoke_key("e".into(), true, true, false));
    write(&bench, " ba");
    key(&bench, Key::Backspace, false, false);
    review(&bench, "changes");
    assert_eq!(pane(&bench), [" b"]);
    assert!(labels(&bench, Popup::Tracking).contains(&("Chỉ riêng tôi".to_owned(), true)));
    bench.app.doc_pane_pick("0", (0.0, 0.0));
    bench.act(Act::DocReview, "reject-picked");
    assert_eq!((words(&bench).as_str(), pane(&bench).len()), ("Một hai", 0));
    bench.act(Act::Undo, "");
    review(&bench, "accept-stop");
    assert_eq!(words(&bench), "Một hai b");
    write(&bench, "!");
    bench.act(Act::Save, "");
    assert!(stored(&bench, &id).changes().is_empty());
}

#[test]
fn tracking_for_everyone_stays_in_the_file() {
    let (bench, id) = writing();
    review(&bench, "track-all");
    write(&bench, "Mới");
    bench.act(Act::Save, "");
    let document = stored(&bench, &id);
    assert!(document.is_tracked_by_all());
    let changes = document.changes();
    assert_eq!((changes[0].kind, changes[0].text.as_str(), changes[0].author.is_empty()), (ChangeKind::Inserted, "Mới", false));
    review(&bench, "track-lock");
    submit(&bench, &["bí mật", "bí mật"]);
    review(&bench, "track-off");
    assert!(bench.app.with_writing(|writing| writing.is_tracked()).unwrap());
    review(&bench, "track-unlock");
    submit(&bench, &["sai"]);
    assert_eq!(bench.app.editor().get_ask_error(), "Mật khẩu không đúng");
    submit(&bench, &["bí mật"]);
    assert!(!bench.app.with_writing(|writing| writing.is_tracked()).unwrap());
}

#[test]
fn comments_are_written_answered_closed_and_removed() {
    let (bench, id) = writing();
    write(&bench, "Giá trị hợp đồng");
    bench.app.look_at_doc(|writing, fonts| {
        writing.view.move_caret(&mut writing.document, fonts, Motion::WordLeft, true);
    });
    assert!(bench.app.docs().invoke_key("m".into(), true, false, true));
    submit(&bench, &["Kiểm lại"]);
    assert_eq!(pane(&bench), ["Đang mở (1)", "Kiểm lại"]);
    let comment = bench.app.doc_comments().remove(0);
    bench.app.doc_pane_pick(&comment.id, (0.0, 0.0));
    assert_eq!(bench.app.with_writing(|writing| writing.document.selected_text()).unwrap(), "đồng");
    review(&bench, "picked-reply");
    submit(&bench, &["Đã kiểm"]);
    review(&bench, "picked-done");
    assert_eq!(pane(&bench), ["Đã xong (1)", "Kiểm lại", "Đã kiểm"]);
    assert_eq!(labels(&bench, Popup::OnComment)[0].0, "Mở lại");
    bench.act(Act::Save, "");
    let kept = stored(&bench, &id).comments().remove(0);
    assert_eq!((kept.quote.as_str(), kept.resolved, kept.replies.len()), ("đồng", true, 1));
    review(&bench, "comment-clear");
    submit(&bench, &[]);
    assert!(bench.app.doc_comments().is_empty() && pane(&bench).is_empty());
}

#[test]
fn a_protected_document_refuses_edits_until_it_is_opened() {
    let (bench, id) = writing();
    write(&bench, "Giữ nguyên");
    review(&bench, "guard");
    submit(&bench, &["", "a", "b"]);
    assert_eq!(bench.app.editor().get_ask_error(), "Hai mật khẩu không khớp");
    submit(&bench, &["", "a", "a"]);
    write(&bench, " không");
    assert_eq!(words(&bench), "Giữ nguyên");
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).guard(), Guard::ReadOnly);
    review(&bench, "guard-off");
    submit(&bench, &["a"]);
    review(&bench, "lock");
    write(&bench, "x");
    assert_eq!(words(&bench), "Giữ nguyên");
    review(&bench, "unlock-all");
    write(&bench, "!");
    assert_eq!(words(&bench), "Giữ nguyên!");
}

#[test]
fn the_password_button_locks_and_opens_a_document() {
    let (bench, id) = writing();
    write(&bench, "Bản chính");
    review(&bench, "password");
    submit(&bench, &["", "abc", "abc"]);
    bench.act(Act::Save, "");
    let page = stored(&bench, &id).page().text("protectHash");
    assert_eq!(page.as_deref(), Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
    review(&bench, "password");
    submit(&bench, &["sai"]);
    assert_eq!(bench.app.editor().get_ask_error(), "Mật khẩu không đúng");
    submit(&bench, &["abc"]);
    write(&bench, "!");
    assert_eq!(words(&bench), "Bản chính!");
}
