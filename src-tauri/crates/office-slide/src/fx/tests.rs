use super::*;
use crate::paint_tests::Shot;
use crate::samples::{ids, open, text_of};
use crate::{Document, LinkTarget, Painter, Pictures};
use office_paint::{Fonts, Rect, Surface};

const BLUE: [u8; 3] = [0, 0, 255];
const WHITE: [u8; 3] = [255, 255, 255];
const WIDTH: usize = 240;
const HEIGHT: usize = 135;

struct Quarter(Shot);

impl Quarter {
    fn at(&self, x: usize, y: usize) -> [u8; 3] {
        self.0.at(x / 4, y / 4)
    }

    fn any(&self, xs: std::ops::Range<usize>, ys: std::ops::Range<usize>, wanted: impl Fn([u8; 3]) -> bool) -> bool {
        self.0.any(xs.start / 4..xs.end / 4, ys.start / 4..ys.end / 4, wanted)
    }
}

fn boxed(id: &str, more: &str) -> String {
    format!(r##"{{"id":"{id}","type":"shape","shapeType":"rectangle","x":40,"y":40,"width":20,"height":20,"fill":"#0000FF","stroke":"transparent"{more}}}"##)
}

fn page(id: &str, (color, change): (&str, &str), elements: &str) -> String {
    format!(r##"{{"id":"{id}","layout":"blank","background":{{"type":"solid","value":"{color}"}},"transition":{change},"elements":[{elements}]}}"##)
}

fn deck(more: &str, pages: &[String]) -> Document {
    open(&format!(r##"{{"kind":"slide","presentation":{{"aspectRatio":"16:9","themeId":"office-classic"{more},"slides":[{}]}}}}"##, pages.join(",")))
}

fn effect(kind: &str, more: &str) -> String {
    format!(r##","animations":[{{"id":"x-{kind}","type":"{kind}","duration":1,"delay":0,"trigger":"on-click","order":1{more}}}]"##)
}

fn shot(mut paint: impl FnMut(&mut Painter, Rect), document: &Document) -> Quarter {
    let mut pixels = vec![0; WIDTH * HEIGHT * 4];
    let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
    let mut surface = Surface::new(&mut pixels, WIDTH as u32, HEIGHT as u32, 0.25);
    paint(&mut Painter { document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut surface }, Rect::new(0.0, 0.0, 960.0, 540.0));
    Quarter(Shot { pixels, width: WIDTH })
}

fn seen(show: &mut Showing, document: &Document, now: f64) -> Quarter {
    shot(|painter, area| show.paint(painter, area, now).unwrap(), document)
}

fn started(document: &Document) -> Showing {
    Showing::start(document, document.show_plan(None, None), 0.0).unwrap()
}

const STILL: &str = r#"{"type":"none","duration":0.5}"#;

#[test]
fn an_entrance_waits_for_the_click_then_moves_into_place() {
    let document = deck("", &[page("s", ("#FFFFFF", STILL), &boxed("a", &effect("fly-in", r#","direction":"left""#)))]);
    let mut show = started(&document);
    assert_eq!(seen(&mut show, &document, 0.0).at(480, 270), WHITE);
    assert!(!show.is_moving(0.0));
    assert_eq!(show.next(&document, 5.0).unwrap(), Answer::Moved);
    assert!(show.is_moving(5.1));
    assert_eq!(seen(&mut show, &document, 5.0).at(480, 270), WHITE);
    assert!(!show.is_moving(6.1));
    assert_eq!(seen(&mut show, &document, 6.1).at(480, 270), BLUE);
    show.back(&document, 7.0).unwrap();
    assert_eq!(seen(&mut show, &document, 7.0).at(480, 270), WHITE);
}

#[test]
fn a_click_during_an_effect_finishes_it_and_the_last_click_ends_the_show() {
    let document = deck("", &[page("s", ("#FFFFFF", STILL), &boxed("a", &effect("fade-in", "")))]);
    let mut show = started(&document);
    show.next(&document, 1.0).unwrap();
    show.next(&document, 1.2).unwrap();
    assert!(show.is_ended());
    show.back(&document, 1.3).unwrap();
    assert_eq!(seen(&mut show, &document, 1.3).at(480, 270), BLUE);
    show.next(&document, 1.4).unwrap();
    assert_eq!(show.next(&document, 1.5).unwrap(), Answer::Left);
}

#[test]
fn every_known_animation_paints_and_ends_as_it_should() {
    for known in ANIMATIONS.iter() {
        let document = deck("", &[page("s", ("#FFFFFF", STILL), &boxed("a", &effect(known.id, "")))]);
        let mut show = started(&document);
        show.next(&document, 1.0).unwrap();
        for step in 0..4 {
            seen(&mut show, &document, 1.0 + f64::from(step) * 0.3);
        }
        let done = seen(&mut show, &document, 9.0);
        match known.category {
            Category::Entrance => assert_eq!(done.at(480, 270), BLUE, "{}", known.id),
            Category::Exit => assert_eq!(done.at(480, 270), WHITE, "{}", known.id),
            _ => {}
        }
    }
}

#[test]
fn every_known_transition_starts_on_the_old_slide_and_ends_on_the_new_one() {
    for known in TRANSITIONS.iter() {
        let change = format!(r#"{{"type":"{}","duration":1}}"#, known.id);
        let document = deck("", &[page("s", ("#FF0000", STILL), ""), page("t", ("#0000FF", &change), "")]);
        let mut show = started(&document);
        show.next(&document, 1.0).unwrap();
        for step in 0..10 {
            seen(&mut show, &document, 1.0 + f64::from(step) * 0.1);
        }
        assert_eq!(seen(&mut show, &document, 2.01).at(480, 270), BLUE, "{}", known.id);
        assert!(!show.is_moving(2.02), "{}", known.id);
    }
}

#[test]
fn a_push_shows_both_slides_side_by_side() {
    let document = deck("", &[page("s", ("#FF0000", STILL), ""), page("t", ("#0000FF", r#"{"type":"push","duration":1,"direction":"from-right"}"#), "")]);
    let mut show = started(&document);
    show.next(&document, 1.0).unwrap();
    let half = seen(&mut show, &document, 1.5);
    assert_eq!((half.at(100, 270), half.at(860, 270)), ([255, 0, 0], BLUE));
}

#[test]
fn a_morph_moves_the_same_element() {
    let moved = boxed("a", "").replace(r#""x":40"#, r#""x":0"#);
    let document = deck("", &[page("s", ("#FFFFFF", STILL), &moved), page("t", ("#FFFFFF", r#"{"type":"morph","duration":1}"#), &boxed("a", ""))]);
    let mut show = started(&document);
    show.next(&document, 1.0).unwrap();
    let half = seen(&mut show, &document, 1.5);
    assert!(half.at(288, 270)[2] > 200 && half.at(288, 270)[0] < 200);
    assert_eq!(seen(&mut show, &document, 2.1).at(480, 270), BLUE);
}

#[test]
fn letters_arrive_one_after_the_other_and_a_trigger_starts_its_own_effect() {
    let words = format!(r##"{{"id":"w","type":"text","x":0,"y":0,"width":100,"height":20,"text":"MMMMMMMM","fontSize":60,"color":"#000000"{}}}"##, effect("fade-in", r#","animateText":"letter""#));
    let answer = boxed("a", &effect("fade-in", r#","triggerElementId":"b""#));
    let button = boxed("b", "").replace(r#""x":40"#, r#""x":70"#);
    let document = deck("", &[page("s", ("#FFFFFF", STILL), &[words, answer, button].join(","))]);
    let mut show = started(&document);
    show.next(&document, 1.0).unwrap();
    let part = seen(&mut show, &document, 1.35);
    let dark = |shot: &Quarter, xs: std::ops::Range<usize>| shot.any(xs, 0..110, |[red, _, _]| red < 235);
    assert!(dark(&part, 0..60) && !dark(&part, 320..480));
    let mut fonts = Fonts::new();
    let (spot, _) = show.spot(&document, &mut fonts, (770.0, 270.0), 3.0).unwrap();
    assert_eq!(spot, Spot::Fire("b".into()));
    show.follow(&document, &spot, 3.0).unwrap();
    assert_eq!(seen(&mut show, &document, 4.1).at(480, 270), BLUE);
}

#[test]
fn links_ranges_loops_and_timings_steer_the_show() {
    let linked = boxed("a", r#","link":{"kind":"slide","slideId":"u"}"#);
    let timed = r#"{"type":"none","duration":0.5,"advanceAfterSeconds":2}"#;
    let pages = [page("s", ("#FFFFFF", timed), &linked), page("t", ("#FF0000", STILL), ""), page("u", ("#00FF00", STILL), "")];
    let document = deck(r#","showSettings":{"loop":true,"rangeFrom":1,"rangeTo":3}"#, &pages);
    let mut show = started(&document);
    let mut fonts = Fonts::new();
    let (spot, on_hover) = show.spot(&document, &mut fonts, (480.0, 270.0), 0.0).unwrap();
    assert_eq!((spot.clone(), on_hover), (Spot::Go(LinkTarget::Slide("u".into()), None), false));
    show.follow(&document, &spot, 0.5).unwrap();
    assert_eq!(show.slide_index(), 2);
    show.next(&document, 1.0).unwrap();
    assert_eq!((show.slide_index(), show.wait(1.5)), (0, Some(1.5)));
    assert_eq!(show.tick(&document, 3.1).unwrap(), Answer::Moved);
    assert_eq!(show.slide_index(), 1);
    let times = show.finish(5.0);
    assert_eq!(times.len(), 3);
}

#[test]
fn effects_are_added_timed_ordered_removed_and_saved() {
    let mut document = deck("", &[page("s", ("#FFFFFF", STILL), &[boxed("a", ""), boxed("b", "")].join(","))]);
    document.add_animation(0, &ids(&["a", "b"]), "fade-in").unwrap();
    document.add_animation(0, &ids(&["a"]), "spin").unwrap();
    let names = |document: &Document| document.animation_rows(0).iter().map(|row| format!("{}:{}", row.element, row.category.id())).collect::<Vec<_>>();
    assert_eq!(names(&document), ["a:entrance", "b:entrance", "a:emphasis"]);
    assert!(document.move_animation(0, 2, true).unwrap());
    assert_eq!(names(&document), ["a:entrance", "a:emphasis", "b:entrance"]);
    assert!(!document.move_animation(0, 0, true).unwrap());
    let row = document.animation_rows(0).remove(1);
    let timing = Timing { repeat: "until-next-click".into(), seconds: 2.5, start: "after-previous".into(), ..document.timing(0, &row.element, &row.id).unwrap() };
    document.set_animation(0, &row.element, (&row.id, &timing)).unwrap();
    let mut again = open(&text_of(&document));
    assert_eq!(again.timing(0, &row.element, &row.id).unwrap(), timing);
    again.remove_animation(0, &row.element, &row.id).unwrap();
    again.clear_animations(0, &ids(&["b"])).unwrap();
    assert_eq!(names(&again), ["a:entrance"]);
    again.undo();
    assert_eq!(names(&again).len(), 2);
}

#[test]
fn transitions_are_changed_spread_and_kept_with_unknown_values() {
    let mut document = deck("", &[page("s", ("#FFFFFF", r#"{"type":"none","duration":0.5,"easing":"in"}"#), ""), page("t", ("#FFFFFF", STILL), "")]);
    document.set_passing(0, &[PassingChange::Kind("push".into())]).unwrap();
    document.set_passing(0, &[PassingChange::After(3.0)]).unwrap();
    document.spread_passing(0).unwrap();
    let again = open(&text_of(&document));
    assert_eq!((again.passing(1).kind.as_str(), again.passing(1).after), ("push", 3.0));
    assert_eq!(text_of(&document).matches(r#""easing":"in""#).count(), 2);
    document.clear_timings().unwrap();
    assert_eq!(document.passing(1).after, 0.0);
}

#[test]
fn a_preview_plays_the_effects_and_ends() {
    let document = deck("", &[page("s", ("#FFFFFF", r#"{"type":"fade","duration":1}"#), &boxed("a", &effect("fade-in", "")))]);
    let mut preview = Preview::effects(&document, 0, |_| true, 0.0).unwrap().unwrap();
    assert_eq!(shot(|painter, area| preview.paint(painter, area, 0.0).unwrap(), &document).at(480, 270), WHITE);
    assert_eq!(shot(|painter, area| preview.paint(painter, area, 1.2).unwrap(), &document).at(480, 270), BLUE);
    assert!(!preview.is_over(1.2) && preview.is_over(2.0));
    assert!(Preview::passing(&document, 0, 0.0).unwrap().is_some());
}

fn heard(show: &mut Showing, now: f64) -> Vec<(String, bool)> {
    show.take_cues(now).into_iter().map(|cue| (cue.sound, cue.loops)).collect()
}

#[test]
fn sounds_follow_slides_effects_and_links() {
    let rings = r#"{"type":"fade","duration":0.5,"sound":"chime","loopSound":true}"#;
    let effects = r#","animations":[{"id":"1","type":"fade","duration":0.5,"order":1,"sound":"coin"},{"id":"2","type":"fade","trigger":"after-previous","duration":0.5,"order":2,"sound":"drum"}]"#;
    let linked = boxed("b", r#","link":{"kind":"next","sound":"click"}"#).replace("\"x\":40", "\"x\":70");
    let document = deck("", &[page("s", ("#FFFFFF", rings), &[boxed("a", effects), linked].join(",")), page("t", ("#FF0000", STILL), "")]);
    let mut show = started(&document);
    let cue = |sound: &str, loops: bool| (sound.to_owned(), loops);
    assert_eq!(heard(&mut show, 0.0), [cue("chime", true)]);
    show.next(&document, 1.0).unwrap();
    assert_eq!(heard(&mut show, 1.2), [cue("coin", false)]);
    assert_eq!(heard(&mut show, 1.4), []);
    assert_eq!(heard(&mut show, 1.6), [cue("drum", false)]);
    let (spot, _) = show.spot(&document, &mut Fonts::new(), (770.0, 270.0), 3.0).unwrap();
    show.follow(&document, &spot, 3.0).unwrap();
    assert_eq!(heard(&mut show, 3.1), [cue("click", false), cue("none", false)]);
}

#[test]
fn effects_skipped_by_a_click_stay_quiet() {
    let effects = r#","animations":[{"id":"1","type":"fade","trigger":"with-previous","delay":2,"duration":0.5,"order":1,"sound":"coin"},{"id":"2","type":"fade","duration":0.5,"order":2}]"#;
    let document = deck("", &[page("s", ("#FFFFFF", STILL), &boxed("a", effects))]);
    let mut show = started(&document);
    show.next(&document, 1.0).unwrap();
    assert_eq!(heard(&mut show, 5.0), [("none".to_owned(), false)]);
}
