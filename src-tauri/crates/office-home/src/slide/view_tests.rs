use super::tests::{deck, fill, stored};
use crate::sheet::tests::Bench;
use crate::{Act, FormField, SlideOutline, Popup};
use office_slide::Tone;
use slint::Model;

pub(super) const PANEL: (f32, f32) = (148.0, 83.0);

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn outline(bench: &Bench) -> Vec<SlideOutline> {
    bench.app.slides().get_outline().iter().collect()
}

fn pick(bench: &Bench, choices: &[(usize, i32)]) {
    let fields = bench.app.editor().get_fields();
    for (index, picked) in choices {
        fields.set_row_data(*index, FormField { picked: *picked, ..fields.row_data(*index).unwrap() });
    }
}

#[test]
fn the_outline_lists_the_slides_and_leads_to_them() {
    let (bench, _) = deck();
    let slides = bench.app.slides();
    tool(&bench, "outline");
    assert!(slides.get_outlining() && outline(&bench).len() == 1);
    bench.act(Act::InsertText, "");
    slides.invoke_typed("Doanh thu quý 4".into());
    bench.act(Act::NewSlide, "6");
    let rows = outline(&bench);
    assert!(rows[0].body.contains("Doanh thu quý 4") && rows[1].active && !rows[0].active, "{rows:?}");
    bench.act(Act::PickSlide, "0");
    assert_eq!(slides.get_slide(), 1);
    assert!(outline(&bench)[0].active);
    bench.act(Act::Sorter, "");
    tool(&bench, "outline");
    assert!(slides.get_outlining() && !slides.get_sorting());
    tool(&bench, "outline");
    assert!(!slides.get_outlining() && outline(&bench).is_empty());
}

#[test]
fn the_notes_page_shows_what_its_master_says() {
    let (bench, id) = deck();
    let slides = bench.app.slides();
    tool(&bench, "notes-page");
    assert!(slides.get_paging() && slides.get_page_picture().size().width > 0 && slides.get_page_number() == "1");
    slides.invoke_note("Chào mọi người".into());
    tool(&bench, "notes-master");
    pick(&bench, &[(0, 1), (4, 0)]);
    fill(&bench, &[(1, "40"), (2, "Công ty A"), (3, "Nội bộ")]);
    assert_eq!((slides.get_page_header().as_str(), slides.get_page_footer().as_str(), slides.get_page_size()), ("Công ty A", "Nội bộ", 28.0));
    assert!(!slides.get_page_shows_slide() && slides.get_page_picture().size().width == 0);
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    assert!(saved.notes_master().unwrap().is_landscape && saved.notes(0).unwrap() == "Chào mọi người");
    bench.act(Act::Undo, "");
    assert!(slides.get_page_shows_slide() && slides.get_page_header().is_empty());
    tool(&bench, "compare");
    assert!(!slides.get_paging() && slides.get_comparing());
}

#[test]
fn the_handout_master_is_kept_and_leads_the_print_layout() {
    let (bench, id) = deck();
    tool(&bench, "handout-master");
    pick(&bench, &[(0, 4), (1, 1), (4, 0)]);
    fill(&bench, &[(2, " Công ty A ")]);
    bench.act(Act::Save, "");
    let master = stored(&bench, &id).handout_master().unwrap();
    assert_eq!((master.per_page, master.is_landscape, master.header.as_str(), master.shows_date, master.shows_number), (6, true, "Công ty A", false, true));
    bench.act(Act::Print, "");
    assert_eq!(bench.app.editor().get_fields().row_data(0).unwrap().picked, 5);
}

#[test]
fn the_slide_and_its_thumbnail_turn_grey_together() {
    let (bench, _) = deck();
    let slides = bench.app.slides();
    slides.invoke_thumbs_seen(0, 0, PANEL.0, PANEL.1);
    bench.act(Act::Background, "#ff0000");
    let greys = |picture: slint::Image| {
        let pixels = picture.to_rgba8().unwrap();
        let middle = pixels.as_slice()[pixels.as_slice().len() / 3 + pixels.width() as usize / 2];
        middle.r == middle.g && middle.g == middle.b
    };
    let seen = || {
        bench.app.paint_next_thumb();
        bench.app.paint_slides();
        (greys(slides.get_picture()), greys(slides.get_thumbs().row_data(0).unwrap().picture))
    };
    assert_eq!(seen(), (false, false));
    bench.app.editor().invoke_show_popup(Popup::SlideTone, 10.0, 10.0);
    let rows: Vec<_> = bench.app.editor().get_rows().iter().collect();
    assert!(rows.len() == Tone::ALL.len() && rows[0].on);
    bench.act(rows[1].act, &rows[1].value);
    assert_eq!(seen(), (true, true));
    bench.act(rows[0].act, &rows[0].value);
    assert_eq!(seen(), (false, false));
}

#[test]
fn every_export_of_the_menu_gives_its_file() {
    let (bench, _) = deck();
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed("Doanh thu quý 4".into());
    bench.act(Act::NewSlide, "6");
    bench.app.editor().invoke_show_popup(Popup::SlideExports, 10.0, 10.0);
    let rows: Vec<_> = bench.app.editor().get_rows().iter().collect();
    rows.iter().for_each(|row| bench.act(row.act, &row.value));
    bench.act(Act::ExportFile, "png");
    let files = bench.app.desk.handed.take();
    assert_eq!(files.len(), 5);
    assert!(files[0].0.ends_with(".ppsx") && office_deck::read(&files[0].1, &files[0].0).is_ok());
    let page = String::from_utf8(files[1].1.clone()).unwrap();
    assert!(files[1].0.ends_with("-Offline.html") && page.matches("<section>").count() == 2 && page.contains("Doanh thu quý 4"));
    assert!(files[2].0.ends_with(".zip") && files[2].1.starts_with(b"PK"));
    assert!(files[3].0.ends_with(".txt") && String::from_utf8(files[3].1.clone()).unwrap().contains("\tDoanh thu quý 4"));
    assert!(files[4].0.ends_with(" - 2.png"));
    bench.act(Act::HideSlide, "0");
    bench.act(Act::HideSlide, "1");
    bench.act(Act::ExportFile, "html");
    assert!(bench.app.desk.handed.take().is_empty());
}

#[test]
fn the_reading_view_plays_the_current_slide_in_the_window() {
    let (bench, _) = deck();
    let slides = bench.app.slides();
    bench.act(Act::NewSlide, "6");
    tool(&bench, "reading");
    assert!(slides.get_showing() && !slides.get_presenter() && slides.get_show_tools());
    assert!(slides.get_show_place().contains("2 / 2"), "{}", slides.get_show_place());
}
