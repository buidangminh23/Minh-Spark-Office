use super::tests::{count, deck, fill, key, stored, SIZE};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, PointerStep, Popup, SlideStep};
use slint::platform::Key;
use slint::{Model, SharedString};

const PLAYED: f64 = 30.0;

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn with_effects() -> (Bench, String) {
    let (bench, id) = deck();
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "effect-add:fade-in");
    bench.act(Act::NewSlide, "1");
    tool(&bench, "passing:push");
    bench.act(Act::FirstPage, "");
    (bench, id)
}

fn wait(bench: &Bench, seconds: f64) {
    bench.app.with_show(|show, _, _| show.ahead += seconds);
}

fn is_moving(bench: &Bench) -> bool {
    bench.app.with_show(|show, _, _| show.running.is_moving(show.now())).unwrap()
}

fn at(bench: &Bench) -> usize {
    bench.app.with_show(|show, _, _| show.running.slide_index()).unwrap()
}

fn marks(bench: &Bench, step: PointerStep, x: f32) {
    bench.app.slides().invoke_show_pointer(step, x, 200.0);
}

fn stage_picture(bench: &Bench) -> slint::Image {
    bench.app.paint_slides();
    bench.app.slides().get_picture()
}

#[test]
fn the_show_plays_effects_before_it_moves_on() {
    let (bench, _) = with_effects();
    bench.act(Act::Present, "");
    let slides = bench.app.slides();
    slides.invoke_show_resized(SIZE.0, SIZE.1);
    assert!(slides.get_showing() && at(&bench) == 0);
    slides.invoke_step_show(SlideStep::Next);
    assert!(is_moving(&bench) && at(&bench) == 0);
    let early = stage_picture(&bench);
    wait(&bench, PLAYED);
    assert!(!is_moving(&bench));
    assert!(stage_picture(&bench) != early);
    marks(&bench, PointerStep::Press, 300.0);
    assert!(at(&bench) == 1 && is_moving(&bench));
    slides.invoke_step_show(SlideStep::Back);
    assert_eq!(at(&bench), 0);
    slides.invoke_step_show(SlideStep::Leave);
    assert!(!slides.get_showing());
    assert_eq!(count(&bench).0, 1);
}

#[test]
fn the_show_blanks_draws_and_erases() {
    let (bench, _) = deck();
    bench.act(Act::Present, "");
    let slides = bench.app.slides();
    slides.invoke_show_resized(SIZE.0, SIZE.1);
    assert!(slides.invoke_show_key("b".into()));
    assert_eq!(slides.get_blank(), 1);
    slides.invoke_step_show(SlideStep::Next);
    assert!(slides.get_blank() == 0 && !slides.get_ended());
    let clean = stage_picture(&bench);
    slides.invoke_show_key("p".into());
    marks(&bench, PointerStep::Press, 100.0);
    marks(&bench, PointerStep::Drag, 400.0);
    marks(&bench, PointerStep::Release, 400.0);
    assert!(!slides.get_ended());
    assert!(stage_picture(&bench) != clean);
    slides.invoke_show_key("c".into());
    assert!(stage_picture(&bench).to_rgba8().unwrap().as_bytes() == clean.to_rgba8().unwrap().as_bytes());
    slides.invoke_show_key("p".into());
    slides.invoke_show_key("l".into());
    assert_eq!(slides.get_show_tool(), 4);
    assert!(slides.invoke_show_key(SharedString::from(Key::Escape)));
    assert_eq!((slides.get_showing(), slides.get_show_tool()), (false, 0));
}

#[test]
fn links_are_followed_during_the_show() {
    let (bench, _) = deck();
    bench.act(Act::NewSlide, "6");
    bench.act(Act::NewSlide, "6");
    bench.act(Act::FirstPage, "");
    bench.act(Act::Shape, "rectangle");
    let area = bench.app.with_deck(|deck| deck.picked()[0].frame()).unwrap();
    let ids = bench.app.with_deck(|deck| deck.picked_ids()).unwrap();
    bench.app.change_deck(|deck, _| deck.document.set_link(0, &ids, Some(&office_slide::ElementLink { target: office_slide::LinkTarget::Last, tip: String::new(), on_hover: false })));
    bench.act(Act::Present, "");
    let slides = bench.app.slides();
    slides.invoke_show_resized(SIZE.0, SIZE.1);
    let (x, y) = ((area.x + area.width / 2.0) as f32 / 100.0 * SIZE.0, (area.y + area.height / 2.0) as f32 / 100.0 * SIZE.1);
    slides.invoke_show_hover(x, y);
    assert!(slides.get_over_link());
    slides.invoke_show_pointer(PointerStep::Press, x, y);
    assert_eq!(at(&bench), 2);
}

#[test]
fn the_speaker_sees_notes_the_clock_and_the_next_slide() {
    let (bench, _) = deck();
    bench.app.slides().invoke_note("Chào mọi người".into());
    bench.act(Act::NewSlide, "1");
    bench.act(Act::FirstPage, "");
    tool(&bench, "presenter");
    let slides = bench.app.slides();
    assert!(slides.get_presenter());
    assert_eq!((slides.get_show_notes().as_str(), slides.get_show_place().as_str()), ("Chào mọi người", "Trang chiếu 1 / 2"));
    assert!(slides.get_next_picture().size().width > 0);
    wait(&bench, 65.0);
    slides.invoke_show_button("tick".into());
    assert!(slides.get_show_clock().starts_with("01:0"));
    slides.invoke_show_button("pause".into());
    wait(&bench, 60.0);
    slides.invoke_show_button("tick".into());
    assert!(slides.get_show_clock().starts_with("01:0") && !slides.get_clock_running());
    slides.invoke_show_button("restart".into());
    assert_eq!(slides.get_show_clock(), "00:00");
    slides.invoke_step_show(SlideStep::Next);
    assert_eq!(slides.get_next_picture().size().width, 0);
    slides.invoke_show_button("full".into());
    assert!(slides.get_showing() && !slides.get_presenter());
    slides.invoke_show_button("leave".into());
    assert!(!slides.get_showing());
}

#[test]
fn a_rehearsal_saves_the_time_of_each_slide() {
    let (bench, id) = deck();
    bench.act(Act::NewSlide, "1");
    tool(&bench, "rehearse");
    let slides = bench.app.slides();
    wait(&bench, 4.0);
    slides.invoke_step_show(SlideStep::Next);
    wait(&bench, 7.0);
    slides.invoke_step_show(SlideStep::Next);
    slides.invoke_step_show(SlideStep::Next);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    assert!(bench.app.editor().get_ask_text().contains("0 phút 11 giây"));
    bench.app.editor().invoke_answer(true);
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    assert_eq!((saved.passing(0).after, saved.passing(1).after), (4.0, 7.0));
    tool(&bench, "setup-forget");
    assert_eq!(bench.app.with_deck(|deck| deck.document.passing(0).after), Some(0.0));
}

#[test]
fn the_show_is_set_up_here() {
    let (bench, id) = deck();
    for _ in 0..3 {
        bench.act(Act::NewSlide, "1");
    }
    tool(&bench, "setup-range");
    fill(&bench, &[(0, "2"), (1, "9")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(1, "3")]);
    for value in ["setup-kind:2", "setup-loops", "setup-still", "setup-pen:#16A34A", "setup-laser:#0078D4"] {
        tool(&bench, value);
    }
    bench.act(Act::Save, "");
    let plan = stored(&bench, &id).show_plan(None, None);
    assert_eq!((plan.order, plan.is_kiosk, plan.without_effects), (vec![1, 2], true, true));
    assert_eq!(stored(&bench, &id).show_settings().pen, "#16A34A");
    bench.act(Act::Present, "");
    let slides = bench.app.slides();
    slides.invoke_step_show(SlideStep::Next);
    assert_eq!(at(&bench), 1);
    slides.invoke_show_key(SharedString::from(Key::Escape));
    assert!(!slides.get_showing());
}

#[test]
fn transitions_are_chosen_timed_and_spread() {
    let (bench, id) = deck();
    bench.act(Act::NewSlide, "1");
    tool(&bench, "passing:wipe");
    assert!(bench.app.slides_screen.preview.borrow().is_some());
    bench.app.paint_slides();
    tool(&bench, "passing-way:from-left");
    tool(&bench, "passing-sound:applause");
    tool(&bench, "passing-time");
    fill(&bench, &[(0, "20")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "1,5"), (2, "3")]);
    tool(&bench, "passing-spread");
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    for slide in 0..2 {
        let passing = saved.passing(slide);
        assert_eq!((passing.kind.as_str(), passing.way.as_str(), passing.sound.as_str()), ("wipe", "from-left", "applause"));
        assert_eq!((passing.seconds, passing.after), (1.5, 3.0));
    }
    bench.act(Act::Undo, "");
    assert_eq!(bench.app.with_deck(|deck| deck.document.passing(0).kind), Some("none".to_owned()));
}

#[test]
fn animations_are_added_ordered_and_removed_in_the_pane() {
    let (bench, id) = deck();
    tool(&bench, "effect-add:fade-in");
    assert_eq!(bench.app.slides().get_pane_rows().row_count(), 0);
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "effect-add:fade-in");
    assert!(bench.app.slides_screen.preview.borrow().is_some());
    bench.act(Act::Shape, "circle");
    tool(&bench, "effect-add:spin");
    tool(&bench, "effect-pane");
    let details = || bench.app.slides().get_pane_rows().iter().map(|row| row.detail.to_string()).collect::<Vec<_>>();
    assert_eq!(details().len(), 2);
    let first = details()[0].clone();
    bench.app.slides().invoke_pane_pick("1".into(), 10.0, 10.0);
    assert_eq!(bench.app.editor().get_popup(), Popup::SlideAnimations);
    tool(&bench, "effect-start:after-previous");
    tool(&bench, "effect-repeat:2");
    tool(&bench, "effect-is:reverses");
    tool(&bench, "effect-time");
    fill(&bench, &[(0, "0,5"), (1, "3")]);
    tool(&bench, "effect-earlier");
    assert!(details()[0].contains("3s") && !details()[0].contains(&first[3..]), "{:?}", details());
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    let row = saved.animation_rows(0).remove(0);
    let timing = saved.timing(0, &row.element, &row.id).unwrap();
    assert_eq!((timing.start.as_str(), timing.repeat.as_str(), timing.reverses, timing.delay), ("after-previous", "2", true, 0.5));
    tool(&bench, "effect-remove");
    assert_eq!(details().len(), 1);
    bench.act(Act::Undo, "");
    assert_eq!(details().len(), 2);
}

#[test]
fn ink_is_drawn_kept_and_erased_on_the_slide() {
    let (bench, id) = deck();
    let slides = bench.app.slides();
    let before = bench.app.with_deck(|deck| deck.document.slide(0).unwrap().elements.len()).unwrap();
    let area = bench.app.with_deck(|deck| deck.view.slide_rect()).unwrap();
    let (x, y) = (area.x + 40.0, area.y + 40.0);
    tool(&bench, "#D83B01");
    tool(&bench, "pen-width:8");
    slides.invoke_pointer(PointerStep::Press, x, y, false);
    slides.invoke_pointer(PointerStep::Drag, x + 100.0, y + 30.0, false);
    bench.app.paint_slides();
    slides.invoke_pointer(PointerStep::Release, x + 100.0, y + 30.0, false);
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    let ink = saved.slide(0).unwrap().elements.last().unwrap().clone();
    assert_eq!((ink.fields.text("inkColor").unwrap(), ink.fields.number("inkWidth")), ("#D83B01".to_owned(), Some(8.0)));
    tool(&bench, "pen:3");
    slides.invoke_pointer(PointerStep::Press, x + 50.0, y + 15.0, false);
    slides.invoke_pointer(PointerStep::Release, x + 50.0, y + 15.0, false);
    assert_eq!(bench.app.with_deck(|deck| deck.document.slide(0).unwrap().elements.len()), Some(before));
    bench.act(Act::Undo, "");
    assert_eq!(bench.app.with_deck(|deck| deck.document.slide(0).unwrap().elements.len()), Some(before + 1));
    assert!(key(&bench, Key::Escape));
    assert!(!bench.app.is_drawing());
}

#[test]
fn rulers_and_grid_lines_are_shown_over_the_slide() {
    let (bench, _) = deck();
    let bytes = || {
        bench.app.paint_slides();
        bench.app.slides().get_picture().to_rgba8().unwrap().as_bytes().to_vec()
    };
    let plain = bytes();
    tool(&bench, "guide:grid");
    let lined = bytes();
    assert!(lined != plain);
    tool(&bench, "guide:ruler");
    assert!(bytes() != lined);
    tool(&bench, "guide:grid");
    tool(&bench, "guide:ruler");
    assert!(bytes() == plain);
}

#[test]
fn a_slide_is_put_back_to_its_layout() {
    let (bench, id) = deck();
    bench.act(Act::NewSlide, "1");
    let color = || bench.app.with_deck(|deck| deck.document.background(1).unwrap()).unwrap();
    let before = color();
    bench.act(Act::Background, "#fee2e2");
    assert!(color() != before);
    tool(&bench, "reset-slide");
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).background(1).unwrap(), before);
}
