use super::show_marks::{LASER, MAGNIFIER, NO_TOOL, SPOTLIGHT};
use super::tests::{deck, SIZE};
use crate::sheet::tests::Bench;
use crate::{Act, SlideStep};

fn showing() -> Bench {
    let (bench, _) = deck();
    bench.app.slides().invoke_note("Nói chậm".into());
    bench.act(Act::Present, "");
    bench.app.slides().invoke_show_resized(SIZE.0, SIZE.1);
    bench.app.paint_slides();
    bench
}

fn press(bench: &Bench, key: &str) -> bool {
    bench.app.slides().invoke_show_key(key.into())
}

#[test]
fn spotlight_magnifier_and_laser_take_turns() {
    let bench = showing();
    let slides = bench.app.slides();
    assert!(press(&bench, "s") && slides.get_show_tool() == SPOTLIGHT && slides.get_spot_mask().size().width > 0);
    slides.invoke_show_button("magnifier".into());
    assert_eq!(slides.get_show_tool(), MAGNIFIER);
    slides.invoke_show_hover(SIZE.0 / 2.0, SIZE.1 / 2.0);
    let first = slides.get_lens();
    slides.invoke_show_hover(0.0, 0.0);
    assert!(first.size().width > 0 && slides.get_lens() != first);
    assert!(press(&bench, "Z") && slides.get_show_tool() == NO_TOOL);
    assert!(press(&bench, "l") && slides.get_show_tool() == LASER);
}

#[test]
fn the_sound_pad_answers_its_keys_and_buttons() {
    let bench = showing();
    let slides = bench.app.slides();
    bench.app.slides_screen.speaker.heard.take();
    slides.invoke_show_button("pad".into());
    assert!(slides.get_show_pad());
    assert!(["1", "2", "3"].iter().all(|key| press(&bench, key)));
    slides.invoke_show_button("sound:4".into());
    assert_eq!(bench.app.slides_screen.speaker.heard.take(), ["applause", "ding", "drum", "fanfare"]);
    assert!(!press(&bench, "5") && !press(&bench, "0"));
}

#[test]
fn the_prompter_reads_the_notes_and_everything_rests_after_the_show() {
    let bench = showing();
    let slides = bench.app.slides();
    assert!(slides.get_show_tools() && press(&bench, "t") && slides.get_show_prompter());
    assert_eq!(slides.get_show_notes(), "Nói chậm");
    press(&bench, "z");
    slides.invoke_show_button("pad".into());
    slides.invoke_step_show(SlideStep::Leave);
    assert!(!slides.get_showing() && !slides.get_show_prompter() && !slides.get_show_pad());
    assert_eq!((slides.get_show_tool(), slides.get_lens().size().width), (NO_TOOL, 0));
}
