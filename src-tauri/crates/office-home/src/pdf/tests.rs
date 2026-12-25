use super::export::parts_of;
use crate::sheet::tests::{bench, Bench};
use crate::{Act, Ask, SaveState};
use office_core::Scope;
use office_pdf::{page_ranges, paint_page, Area, Document, Opened, Request, Turn};
use slint::{ComponentHandle, Model};
use std::sync::Arc;

fn reader() -> (Bench, String) {
    let bench = bench();
    bench.app.request(vec!["new:pdf".to_owned()]);
    let id = bench.app.desk.current.borrow().clone();
    bench.app.pages().invoke_resized(900.0, 600.0);
    bench.app.pages().invoke_thumbs_seen(0.0, 600.0);
    (bench, id)
}

fn pages(bench: &Bench) -> (i32, i32) {
    (bench.app.pages().get_page(), bench.app.pages().get_pages())
}

fn fill(bench: &Bench, values: &[&str]) {
    let fields = bench.app.editor().get_fields();
    for (index, value) in values.iter().enumerate() {
        let field = fields.row_data(index).unwrap();
        fields.set_row_data(index, crate::FormField { value: (*value).into(), ..field });
    }
    bench.app.editor().invoke_answer(true);
}

fn stored(bench: &Bench, id: &str) -> Document {
    let bytes = bench.core.load_content(&Scope::Drafts, id).unwrap().unwrap();
    let Ok(Opened::Ready(document)) = Document::open(&bytes) else { panic!("the saved PDF must open again") };
    document
}

#[test]
fn a_new_pdf_gains_pages_and_saves() {
    let (bench, id) = reader();
    assert_eq!(pages(&bench), (1, 1));
    bench.act(Act::BlankPage, "");
    bench.act(Act::BlankPage, "");
    assert_eq!(pages(&bench).1, 3);
    assert_eq!(bench.app.editor().get_state(), SaveState::Unsaved);
    bench.act(Act::Save, "");
    assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
    assert_eq!(stored(&bench, &id).pages().len(), 3);
}

#[test]
fn pages_are_deleted_only_after_a_second_yes_and_never_all() {
    let (bench, _) = reader();
    bench.act(Act::BlankPage, "");
    bench.act(Act::BlankPage, "");
    bench.act(Act::DeletePages, "");
    fill(&bench, &["1-3"]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &["9"]);
    assert!(bench.app.editor().get_ask_error().contains('9'));
    fill(&bench, &["2"]);
    assert_eq!((bench.app.editor().get_ask(), pages(&bench).1), (Ask::Form, 3));
    bench.app.editor().invoke_answer(true);
    assert_eq!((bench.app.editor().get_ask(), pages(&bench).1), (Ask::None, 2));
}

#[test]
fn turning_and_cropping_change_the_file() {
    let (bench, _) = reader();
    let size = || bench.app.with_reader(|reader| reader.document.pages()[0]).unwrap();
    let before = size();
    bench.act(Act::RotatePages, "");
    fill(&bench, &["1"]);
    assert_eq!(size(), (before.1, before.0));
    bench.act(Act::Crop, "");
    fill(&bench, &["0", "0", "0", "0"]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &["10", "0", "0", "0"]);
    assert!(size().1 < before.0 - 28.0);
}

#[test]
fn moving_between_pages_follows_keys_and_fields() {
    let (bench, _) = reader();
    (0..4).for_each(|_| bench.act(Act::BlankPage, ""));
    bench.act(Act::FirstPage, "");
    assert_eq!(pages(&bench), (1, 5));
    bench.act(Act::NextPage, "");
    assert_eq!(pages(&bench).0, 2);
    bench.act(Act::GoToPage, "");
    fill(&bench, &["8"]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &["4"]);
    assert_eq!(pages(&bench).0, 4);
    bench.act(Act::LastPage, "");
    assert_eq!(pages(&bench).0, 5);
    bench.act(Act::ZoomIn, "");
    assert!(!bench.app.editor().get_tools().fitted);
    bench.act(Act::FitWidth, "");
    assert!(bench.app.editor().get_tools().fitted);
}

#[test]
fn properties_are_written_into_the_file() {
    let (bench, _) = reader();
    bench.act(Act::Properties, "");
    fill(&bench, &["Hồ sơ mẫu", "Nguyễn Văn A"]);
    let file = bench.app.with_reader(|reader| reader.document.file()).unwrap();
    let had = office_pdf::Properties::read(&file).unwrap();
    assert_eq!((had.title.as_str(), had.author.as_str()), ("Hồ sơ mẫu", "Nguyễn Văn A"));
}

#[test]
fn a_picture_of_an_older_file_is_ignored() {
    let (bench, _) = reader();
    let scale = bench.app.home.window().scale_factor();
    let wanted = |bench: &Bench| bench.app.with_reader(|reader| (reader.round, reader.view.request(reader.view.spots()[0], scale), reader.document.file())).unwrap();
    let painted = |request: Request, file: &Arc<Vec<u8>>| {
        let mut picture = paint_page(file.clone(), request.page, 72.0).unwrap();
        picture.pixels = vec![255; request.area.width as usize * request.area.height as usize * 4];
        picture.request = request;
        picture
    };
    let (round, request, file) = wanted(&bench);
    bench.app.take_picture(round, request, Some(painted(request, &file)));
    assert_eq!(bench.app.with_reader(|reader| reader.pictures.len()), Some(1));
    bench.act(Act::BlankPage, "");
    bench.app.take_picture(round, request, Some(painted(request, &file)));
    assert_eq!(bench.app.with_reader(|reader| reader.pictures.len()), Some(0));
    let odd = Request { page: 0, width: 1, height: 1, turn: Turn::Half, area: Area { left: 0, top: 0, width: 1, height: 1 } };
    bench.app.take_picture(round + 1, odd, Some(painted(odd, &file)));
    assert_eq!(bench.app.with_reader(|reader| reader.pictures.len()), Some(0));
}

#[test]
fn splitting_makes_one_file_or_an_archive() {
    let (bench, _) = reader();
    bench.act(Act::BlankPage, "");
    bench.act(Act::BlankPage, "");
    let file = bench.app.with_reader(|reader| reader.document.file()).unwrap();
    let (name, single) = parts_of(&file, &page_ranges("1-2", 3).unwrap(), "Mẫu").unwrap();
    assert!(name.ends_with(".pdf") && single.starts_with(b"%PDF-"));
    let (name, several) = parts_of(&file, &page_ranges("1, 2-3", 3).unwrap(), "Mẫu").unwrap();
    let archive = zip::ZipArchive::new(std::io::Cursor::new(several)).unwrap();
    assert!(name.ends_with(".zip"));
    assert_eq!(archive.len(), 2);
}

#[test]
fn merging_refuses_other_files_and_adds_pages() {
    let (bench, _) = reader();
    let file = bench.app.with_reader(|reader| reader.document.file().to_vec()).unwrap();
    bench.app.merge_picked(vec![("anh.pdf".to_owned(), b"not a pdf".to_vec())]);
    assert_eq!(pages(&bench).1, 1);
    bench.app.merge_picked(vec![("a.pdf".to_owned(), file.clone()), ("b.pdf".to_owned(), file)]);
    assert_eq!(pages(&bench).1, 3);
}

#[test]
fn sheets_and_pdfs_share_the_tab_strip() {
    let (bench, id) = reader();
    let editor = bench.app.editor();
    assert_eq!((editor.get_kind(), editor.get_documents().row_count()), (crate::Kind::Pdf, 2));
    bench.act(Act::PickTab, "sheet-sample");
    assert_eq!((editor.get_kind(), editor.get_ribbon()), (crate::Kind::Sheet, 1));
    bench.write("B2", "7");
    bench.act(Act::PickTab, &id);
    assert_eq!((editor.get_kind(), editor.get_ribbon()), (crate::Kind::Pdf, 2));
    bench.act(Act::Close, "");
    assert_eq!(editor.get_kind(), crate::Kind::Sheet);
}
