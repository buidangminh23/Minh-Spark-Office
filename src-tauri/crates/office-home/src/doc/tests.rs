use crate::sheet::tests::{bench, Bench};
use crate::{Act, Ask, PointerStep, Popup, SaveState};
use office_core::Scope;
use office_doc::{Document, Opened};
use slint::platform::Key;
use slint::{Model, SharedString};

const SIZE: (f32, f32) = (1000.0, 600.0);

pub(super) fn writing() -> (Bench, String) {
    let bench = bench();
    bench.app.request(vec!["new:doc".to_owned()]);
    let id = bench.app.desk.current.borrow().clone();
    bench.app.docs().invoke_resized(SIZE.0, SIZE.1);
    (bench, id)
}

pub(super) fn write(bench: &Bench, text: &str) {
    bench.app.docs().invoke_typed(text.into());
}

pub(super) fn key(bench: &Bench, key: Key, control: bool, shift: bool) -> bool {
    bench.app.docs().invoke_key(SharedString::from(key), control, shift, false)
}

pub(super) fn words(bench: &Bench) -> String {
    bench
        .app
        .with_writing(|writing| {
            let here = writing.document.selection().clone();
            writing.document.select_all();
            let text = writing.document.selected_text();
            writing.document.select(here);
            text
        })
        .unwrap()
}

pub(super) fn stored(bench: &Bench, id: &str) -> Document {
    let bytes = bench.core.load_content(&Scope::Drafts, id).unwrap().unwrap();
    let Ok(Opened::Ready(document)) = Document::open(&bytes) else { panic!("the saved document must open again") };
    *document
}

pub(super) fn submit(bench: &Bench, values: &[&str]) {
    let editor = bench.app.editor();
    assert_eq!(editor.get_ask(), Ask::Form);
    let fields = editor.get_fields();
    for (index, value) in values.iter().enumerate() {
        let mut field = fields.row_data(index).unwrap();
        field.value = (*value).into();
        fields.set_row_data(index, field);
    }
    editor.invoke_answer(true);
}

#[test]
fn typed_text_is_formatted_undone_and_saved() {
    let (bench, id) = writing();
    bench.act(Act::Bold, "");
    write(&bench, "Xin chào");
    assert!(bench.app.editor().get_tools().bold);
    key(&bench, Key::Return, false, false);
    write(&bench, "Dòng hai");
    assert_eq!(words(&bench), "Xin chào\nDòng hai");
    bench.act(Act::Undo, "");
    assert_ne!(words(&bench), "Xin chào\nDòng hai");
    bench.act(Act::Redo, "");
    assert_eq!(bench.app.editor().get_state(), SaveState::Unsaved);
    bench.act(Act::Save, "");
    assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
    assert_eq!(stored(&bench, &id).counts().words, 4);
}

#[test]
fn styles_and_lists_show_on_the_ribbon() {
    let (bench, _) = writing();
    write(&bench, "Mục");
    bench.act(Act::BlockStyle, "h2");
    let tools = bench.app.editor().get_tools();
    assert_eq!((tools.block_style.as_str(), tools.size.as_str()), ("Đề mục 2", "18"));
    bench.act(Act::BlockStyle, "quote");
    assert!(bench.app.editor().get_tools().quote);
    bench.act(Act::BlockStyle, "normal");
    let tools = bench.app.editor().get_tools();
    assert!(!tools.quote && tools.block_style == "Nội dung");
    bench.act(Act::Checklist, "");
    assert!(bench.app.editor().get_tools().checklist);
}

#[test]
fn a_table_brings_its_own_ribbon() {
    let (bench, _) = writing();
    let tabs = bench.app.editor().get_ribbons().row_count();
    bench.act(Act::InsertTable, "2x3");
    assert_eq!(bench.app.editor().get_ribbons().row_count(), tabs + 1);
    write(&bench, "A");
    bench.act(Act::InsertRow, "below");
    bench.act(Act::Fill, "#fde68a");
    bench.act(Act::DeleteTable, "");
    assert_eq!(bench.app.editor().get_ribbons().row_count(), tabs);
}

#[test]
fn find_steps_through_and_replaces() {
    let (bench, _) = writing();
    write(&bench, "một hai một ba một");
    bench.act(Act::Find, "");
    let docs = bench.app.docs();
    docs.set_find_text("một".into());
    docs.invoke_find_next(false);
    assert_eq!(docs.get_found(), "Kết quả 1 trên 3");
    docs.invoke_find_next(true);
    assert_eq!(docs.get_found(), "Kết quả 3 trên 3");
    docs.set_replace_text("1".into());
    docs.invoke_replace(false);
    assert_eq!(words(&bench), "một hai một ba 1");
    docs.invoke_replace(true);
    assert_eq!(docs.get_found(), "Đã thay 2 chỗ");
    assert_eq!(words(&bench), "1 hai 1 ba 1");
    key(&bench, Key::Escape, false, false);
    assert!(!docs.get_finding());
}

#[test]
fn replacing_everything_reaches_the_headers() {
    let (bench, _) = writing();
    bench.app.change_doc(|document| document.set_page("header", &"mẫu và mẫu".into()));
    bench.act(Act::Find, "");
    let docs = bench.app.docs();
    docs.set_find_text("mẫu".into());
    docs.invoke_find_next(false);
    assert_eq!(docs.get_found(), "2 kết quả ở đầu trang và chân trang");
    docs.set_replace_text("thử".into());
    docs.invoke_replace(true);
    assert_eq!(docs.get_found(), "Đã thay 2 chỗ");
    assert_eq!(bench.app.with_writing(|writing| writing.document.page().text("header")).flatten().as_deref(), Some("thử và thử"));
}

#[test]
fn copied_text_is_pasted_with_and_without_its_format() {
    let (bench, _) = writing();
    bench.act(Act::Italic, "");
    write(&bench, "nghiêng");
    bench.act(Act::SelectAll, "");
    bench.act(Act::Copy, "");
    key(&bench, Key::End, true, false);
    bench.act(Act::Paste, "");
    assert_eq!(words(&bench), "nghiêngnghiêng");
    bench.act(Act::SelectAll, "");
    bench.act(Act::Cut, "");
    assert_eq!(words(&bench), "");
}

#[test]
fn a_double_click_picks_a_word_and_a_third_the_paragraph() {
    let (bench, _) = writing();
    write(&bench, "Xin chào các bạn");
    let docs = bench.app.docs();
    let caret = docs.get_caret();
    let (x, y) = (caret.x - 4.0, caret.y + caret.size / 2.0);
    docs.invoke_pointer(PointerStep::Double, x, y, false, false);
    let picked = || bench.app.with_writing(|writing| writing.document.selected_text()).unwrap();
    assert_eq!(picked().trim(), "bạn");
    docs.invoke_pointer(PointerStep::Press, x, y, false, false);
    assert_eq!(picked().trim(), "Xin chào các bạn");
    docs.invoke_pointer(PointerStep::Release, x, y, false, false);
    docs.invoke_pointer(PointerStep::Context, x, y, false, false);
    assert_eq!(bench.app.editor().get_popup(), Popup::OnText);
}

#[test]
fn margins_and_links_check_what_is_typed() {
    let (bench, _) = writing();
    bench.act(Act::Margins, "");
    submit(&bench, &["2", "1,5", "2", "99"]);
    assert_ne!(bench.app.editor().get_ask_error(), "");
    submit(&bench, &["2", "1,5", "2", "3"]);
    let margins = bench.app.with_writing(|writing| writing.document.page().json("margins")).unwrap().unwrap();
    assert_eq!((margins["top"].as_f64(), margins["left"].as_f64()), (Some(76.0), Some(113.0)));
    bench.act(Act::Link, "");
    submit(&bench, &["example.com", "Trang mẫu"]);
    assert_eq!(words(&bench), "Trang mẫu");
}

#[test]
fn a_page_break_moves_the_caret_to_the_next_page() {
    let (bench, _) = writing();
    write(&bench, "Trang một");
    assert!(key(&bench, Key::Return, true, false));
    write(&bench, "Trang hai");
    let docs = bench.app.docs();
    assert_eq!(docs.get_pages(), 2);
    let caret = docs.get_caret();
    assert!(caret.y >= 0.0 && caret.y + caret.size <= SIZE.1);
    bench.act(Act::GoToPage, "");
    submit(&bench, &["2"]);
    assert_eq!(docs.get_page(), 2);
    bench.act(Act::GoToPage, "");
    submit(&bench, &["1"]);
    assert_eq!(docs.get_page(), 1);
}

#[test]
fn the_brush_carries_the_look_to_other_words() {
    let (bench, _) = writing();
    write(&bench, "thường ");
    bench.act(Act::Bold, "");
    write(&bench, "đậm");
    bench.act(Act::Painter, "");
    assert!(bench.app.editor().get_tools().painter);
    key(&bench, Key::Home, true, false);
    let docs = bench.app.docs();
    let caret = docs.get_caret();
    docs.invoke_pointer(PointerStep::Double, caret.x + 4.0, caret.y + caret.size / 2.0, false, false);
    assert!(bench.app.editor().get_tools().bold);
    assert!(!bench.app.editor().get_tools().painter);
}

#[test]
fn what_other_programs_copy_keeps_its_format() {
    let (bench, _) = writing();
    let html = "<p>Một <b>đậm</b></p><table><tr><td>ô</td></tr></table><img src='https://a.vn/a.png'>";
    assert!(bench.app.desk.board.borrow_mut().put_styled("Một đậm", html.to_owned(), false));
    bench.app.act_on_doc(Act::Paste, "");
    assert!(words(&bench).contains("Một đậm"));
    assert!(bench.app.with_writing(|writing| writing.document.blocks().iter().any(|block| block.kind == office_doc::Kind::Table)).unwrap());
}

#[test]
fn several_lines_typed_at_once_become_paragraphs() {
    let (bench, _) = writing();
    let before = bench.app.with_writing(|writing| writing.document.blocks().len()).unwrap();
    bench.app.type_in_doc("a\nb\nc");
    assert_eq!(bench.app.with_writing(|writing| writing.document.blocks().len()).unwrap(), before + 2);
}

#[test]
fn every_export_of_the_menu_gives_its_file() {
    let (bench, _) = writing();
    write(&bench, "Bảng khối lượng");
    bench.act(Act::InsertTable, "2x2");
    bench.app.editor().invoke_show_popup(Popup::Exports, 10.0, 10.0);
    let rows: Vec<_> = bench.app.editor().get_rows().iter().filter(|row| row.act != Act::None).collect();
    assert!(rows.iter().all(|row| matches!(row.act, Act::ExportFile | Act::ExportOffice | Act::ExportPdf)));
    rows.iter().for_each(|row| bench.act(row.act, &row.value));
    let names: Vec<String> = bench.app.desk.handed.take().into_iter().map(|(name, file)| {
        assert!(!file.is_empty(), "{name}");
        name
    }).collect();
    let endings = [".docx", ".dotx", ".doc", ".xml", ".odt", ".rtf", ".pdf", ".xps", ".html", ".mht", " - web.zip", ".md", ".txt", ".tex", ".epub", ".pptx", " - trinh chieu.html", ".xlsx", ".csv", ".png", ".jpg", ".webp", " - tat ca dinh dang.zip"];
    assert_eq!(names.len(), endings.len(), "{names:?}");
    assert!(names.iter().zip(endings).all(|(name, ending)| name.ends_with(ending)), "{names:?}");
    assert!(bench.launched.borrow().is_empty());
}
