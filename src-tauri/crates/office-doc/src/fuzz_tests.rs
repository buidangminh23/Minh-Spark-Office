use crate::tests::{ready, sample, shape, undone};
use crate::*;
use office_paint::{Fonts, Surface};

const LAYOUT_SEEDS: u64 = 60;
const SEEDS: u64 = 300;

struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % sides
    }
}

fn wander(document: &mut Document, dice: &mut Dice) {
    let mut spot = || {
        let top = dice.roll(document.blocks().len());
        Position::new(vec![top, dice.roll(3), dice.roll(3), dice.roll(2)], dice.roll(12))
    };
    let (anchor, head) = (spot(), spot());
    let caret = dice.roll(2) == 0;
    document.select(if caret { Selection::caret(head) } else { Selection { anchor, head } });
}

fn random_edit(document: &mut Document, dice: &mut Dice) {
    match dice.roll(36) {
        0..=2 => document.type_text("ộ x"),
        3 | 4 => document.enter(),
        5 | 6 => document.backspace(Unit::Letter),
        7 => document.backspace(Unit::Word),
        8 => document.delete_forward(Unit::Word),
        9 => document.tab(),
        10 => document.back_tab(),
        11 => document.toggle_list(ListKind::Bullet),
        12 => document.toggle_list(ListKind::Task),
        13 => document.toggle_quote(),
        14 => document.insert_table(2, 3),
        15 => document.add_row(dice.roll(2) == 0),
        16 => document.add_column(dice.roll(2) == 0),
        17 => document.delete_row(),
        18 => document.delete_column(),
        19..=23 => random_block(document, dice),
        24..=33 => random_extra(document, dice),
        _ => {
            let clip = document.copy();
            wander(document, dice);
            if let Some(clip) = clip {
                document.paste(&clip);
            }
        }
    }
}

fn random_block(document: &mut Document, dice: &mut Dice) {
    match dice.roll(5) {
        0 => document.set_block_style(&[BlockStyle::Heading(3), BlockStyle::Code, BlockStyle::Paragraph][dice.roll(3)]),
        1 => document.toggle(MarkKind::Bold),
        2 => document.insert_page_break(),
        3 => document.insert_rule(),
        _ => document.line_break(),
    }
}

fn random_extra(document: &mut Document, dice: &mut Dice) {
    match dice.roll(10) {
        0 => document.toggle_list(ListKind::Numbered),
        1 => document.indent(dice.roll(2) == 0),
        2 => document.paste_text("một\nhai\n\nba"),
        3 => document.set_cell_color(Some("#ffeecc")),
        4 => document.insert_image("data:image/png;base64,AAAA", "", Some(50.0)),
        5 => document.set_link("https://example.com"),
        6 => document.set_column_widths(&[80.0, 90.0]),
        7 => document.delete_table(),
        8 => drop(document.cut()),
        _ => drop(document.replace_all(&Query { text: "o".into(), ..Query::default() }, "ô")),
    }
}

#[test]
fn random_edits_stay_valid_and_undo_exactly() {
    for seed in 0..SEEDS {
        let mut dice = Dice(seed);
        let mut document = ready(&sample());
        let before = document.bytes().unwrap();
        for step in 0..40 {
            wander(&mut document, &mut dice);
            let last = shape(&document);
            random_edit(&mut document, &mut dice);
            for end in [&document.selection().anchor, &document.selection().head] {
                assert!(crate::tree::node_at(document.blocks(), &end.path).is_some_and(|node| !matches!(node.body, Body::Blocks(_))), "seed {seed} step {step} {end:?}\n{last}");
            }
            let bytes = document.bytes().unwrap();
            let again = Document::open(&bytes).unwrap();
            let Opened::Ready(again) = again else { panic!("seed {seed} step {step}: {last}\n{}", shape(&document)) };
            assert_eq!(again.bytes().unwrap(), bytes, "seed {seed} step {step}");
        }
        let after = document.bytes().unwrap();
        undone(&mut document, &before);
        while document.redo() {}
        assert_eq!(document.bytes().unwrap(), after, "redo {seed}");
    }
}

#[test]
fn random_edits_lay_out_like_a_fresh_view() {
    let mut fonts = Fonts::new();
    for seed in 0..LAYOUT_SEEDS {
        let mut dice = Dice(seed);
        let mut document = ready(&sample());
        let mut view = View::new(&document, &mut fonts, "");
        view.resize(400.0, 500.0);
        let mut pixels = vec![0; 400 * 500 * 4];
        for step in 0..30 {
            wander(&mut document, &mut dice);
            random_edit(&mut document, &mut dice);
            view.reveal(&document, &mut fonts);
            let mut surface = Surface::new(&mut pixels, 400, 500, 1.0);
            view.paint(&mut Painter { document: &document, fonts: &mut fonts, surface: &mut surface, caret: true });
            let caret = view.caret(&document, &mut fonts).unwrap();
            assert!(caret.bottom() > 0.0 && caret.y < 500.0, "seed {seed} step {step} {caret:?}");
        }
        assert_eq!(view.places, View::new(&document, &mut fonts, "").places, "seed {seed}");
    }
}
