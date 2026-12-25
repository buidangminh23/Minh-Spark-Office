use crate::samples::{deck, ids, open, picture, single, text_of, DECK};
use crate::{Align, Aspect, Brush, Bullet, ChartKind, Caps, Direction, Document, ElementChange, Focus, Layout, LineStyle, Missing, Opened, Order, SlideError, Spread, SmartKind, TextAlign, TextCase, TextChange, VerticalAlign, SHAPES};
use office_paint::Color;

type Edit = fn(&mut Document) -> Result<(), SlideError>;

const EDITS: [(&str, Edit); 52] = [
    ("add slide", |deck| deck.add_slide(0, Layout::Comparison).map(drop)),
    ("duplicate slide", |deck| deck.duplicate_slide(0).map(drop)),
    ("delete slide", |deck| deck.delete_slide(0).map(drop)),
    ("move slide", |deck| deck.move_slide(0, 1).map(drop)),
    ("hide slide", |deck| deck.hide_slide(0, true)),
    ("notes", |deck| deck.set_notes(0, "mới")),
    ("background", |deck| deck.set_background(0, Color::rgb(1, 2, 3))),
    ("background everywhere", |deck| deck.use_background_everywhere(0)),
    ("add text", |deck| deck.add_text(0).map(drop)),
    ("add shape", |deck| deck.add_shape(0, "star").map(drop)),
    ("add line", |deck| deck.add_shape(0, "arrow-line").map(drop)),
    ("add picture", |deck| deck.add_image(0, &picture(4, 4, |_, _| [9, 9, 9, 255])).map(drop)),
    ("delete", |deck| deck.delete(0, &ids(&["a", "b"]))),
    ("duplicate", |deck| deck.duplicate(0, &ids(&["a", "b"])).map(drop)),
    ("paste", |deck| { let clip = deck.copy(0, &ids(&["a", "b", "c"]))?; deck.paste(1, &clip).map(drop) }),
    ("align", |deck| deck.align(0, &ids(&["a", "b"]), Align::Right)),
    ("distribute", |deck| deck.distribute(0, &ids(&["a", "b", "d"]), Spread::Vertical)),
    ("order", |deck| deck.reorder(0, &ids(&["d"]), Order::Back)),
    ("group", |deck| deck.group(0, &ids(&["a", "d"]))),
    ("ungroup", |deck| deck.ungroup(0, &ids(&["b"]))),
    ("fill", |deck| deck.change(0, &ids(&["b"]), &ElementChange::Fill(None))),
    ("gradient", |deck| deck.change(0, &ids(&["b"]), &ElementChange::Gradient("linear-gradient(red, blue)".to_owned()))),
    ("outline", |deck| deck.change(0, &ids(&["b"]), &ElementChange::Outline(Some(Color::BLACK)))),
    ("outline width", |deck| deck.change(0, &ids(&["b"]), &ElementChange::OutlineWidth(3.0))),
    ("outline style", |deck| deck.change(0, &ids(&["b"]), &ElementChange::OutlineStyle(LineStyle::Dashed))),
    ("opacity", |deck| deck.change(0, &ids(&["a", "b"]), &ElementChange::Opacity(0.5))),
    ("rotation", |deck| deck.change(0, &ids(&["a"]), &ElementChange::Rotation(-30.0))),
    ("flip", |deck| deck.change(0, &ids(&["b"]), &ElementChange::FlipHorizontal)),
    ("text", |deck| deck.set_text(0, &"a".into(), "Mới")),
    ("bold", |deck| deck.format_text(0, &ids(&["a", "b"]), &TextChange::Bold(true))),
    ("bullets", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Bullets(Some(Bullet::Number)))),
    ("text align", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Align(TextAlign::Justify))),
    ("vertical align", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Vertical(VerticalAlign::Bottom))),
    ("range bold", |deck| deck.format_range(0, &"a".into(), 0..3, &TextChange::Bold(true))),
    ("range align", |deck| deck.format_range(0, &"a".into(), 0..3, &TextChange::Align(TextAlign::Right))),
    ("range case", |deck| deck.format_range(0, &"a".into(), 0..3, &TextChange::Case(TextCase::Upper))),
    ("caps", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Caps(Caps::Small))),
    ("columns", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Columns(2))),
    ("direction", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Direction(Some(Direction::Stacked)))),
    ("spacing", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Spacing(3.0))),
    ("word art", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::WordArt(3))),
    ("case", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Case(TextCase::Upper))),
    ("clear", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Clear)),
    ("raise", |deck| deck.format_text(0, &ids(&["a"]), &TextChange::Raise(30.0))),
    ("format painter", |deck| {
        let brush = Brush::of(deck.element(0, "b")?);
        deck.paint_format(0, &ids(&["a"]), &brush)
    }),
    ("add chart", |deck| deck.add_chart(0, ChartKind::Line).map(|_| ())),
    ("add smart art", |deck| deck.add_smart_art(0, SmartKind::Cycle).map(|_| ())),
    ("text to smart art", |deck| deck.set_smart_kind(0, &ids(&["a"]), SmartKind::List)),
    ("add icon", |deck| deck.add_icon(0, "star").map(|_| ())),
    ("add formula", |deck| deck.add_formula(0, "x^2").map(|_| ())),
    ("chart kind", |deck| deck.set_chart_kind(0, &ids(&["e"]), ChartKind::Pie)),
    ("add word art", |deck| deck.add_word_art(0, 5).map(|_| ())),
];

#[test]
fn an_untouched_presentation_keeps_every_byte() {
    assert_eq!(text_of(&deck()), DECK);
}

#[test]
fn every_edit_is_undone_and_redone_exactly() {
    for (name, edit) in EDITS {
        let mut deck = deck();
        edit(&mut deck).unwrap();
        let changed = text_of(&deck);
        assert_ne!(changed, DECK, "{name}");
        assert!(deck.is_changed() && deck.can_undo(), "{name}");
        deck.undo().unwrap();
        assert!(!deck.can_undo(), "{name} took more than one step");
        assert_eq!(text_of(&deck), DECK, "{name}");
        deck.redo().unwrap();
        assert_eq!(text_of(&deck), changed, "{name}");
        serde_json::from_str::<serde_json::Value>(&changed).unwrap();
    }
}

#[test]
fn an_edit_leaves_the_rest_of_the_file_alone() {
    let mut deck = deck();
    deck.set_text(0, &"a".into(), "Hãy xem trang chủ nhé").unwrap();
    deck.change(0, &ids(&["b"]), &ElementChange::Fill(Some(Color::rgb(255, 0, 0)))).unwrap();
    let wanted = DECK
        .replace("Xem trang chủ nhé", "Hãy xem trang chủ nhé")
        .replace(r#""start":4"#, r#""start":8"#)
        .replace(r##""fill":"#0000FF","stroke":"transparent","groupId":"g","zIndex":12,"morphKey":"m-1""##, r##""fill":"#FF0000","stroke":"transparent","groupId":"g","zIndex":12,"morphKey":"m-1","fillType":"solid""##);
    assert_eq!(text_of(&deck), wanted);
}

#[test]
fn a_new_presentation_is_the_one_the_web_makes() {
    let made = text_of(&Document::new(Aspect::Wide, "office-classic").unwrap());
    let id = made.split(r#""id":"slide-"#).nth(1).unwrap().split('"').next().unwrap();
    assert_eq!(made.replace(id, "STAMP"), include_str!("blank.json"));
    assert_eq!(id.split('-').map(str::len).collect::<Vec<_>>(), [13, 7]);
}

#[test]
fn every_layout_can_be_added() {
    let mut deck = deck();
    for layout in Layout::ALL {
        let last = deck.slide_count() - 1;
        assert_eq!(deck.add_slide(last, layout).unwrap(), last + 1);
        assert!(!text_of(&deck).contains('@'), "{layout:?}");
    }
    assert!(text_of(&deck).contains("Tiêu đề trang chiếu 4"));
}

#[test]
fn a_new_slide_follows_the_changed_theme() {
    let themed = DECK.replace(r#""author""#, r##""themeOverrides":{"colors":{"primaryColor":"#123456"},"fonts":{"titleFont":"Georgia"}},"author""##);
    let mut deck = open(&themed);
    deck.add_slide(1, Layout::Section).unwrap();
    let title = &deck.slide(2).unwrap().elements[0];
    assert_eq!((title.fields.text("color").as_deref(), title.fields.text("fontFamily").as_deref()), (Some("#123456"), Some("Georgia")));
}

#[test]
fn a_duplicated_slide_points_at_its_own_elements() {
    let mut deck = deck();
    assert_eq!(deck.duplicate_slide(0).unwrap(), 1);
    let copy = deck.slide(1).unwrap().clone();
    let (first, second) = (&copy.elements[0], &copy.elements[1]);
    let animations: Vec<crate::Fields> = first.fields.get("animations").unwrap();
    assert_eq!(animations[0].text("triggerElementId").as_deref(), Some(second.id.as_ref()));
    let comments: Vec<crate::Fields> = copy.fields.get("comments").unwrap();
    assert_eq!(comments[0].text("elementId").as_deref(), Some(first.id.as_ref()));
    assert_ne!(first.id.as_ref(), "a");
}

#[test]
fn pasted_groups_become_new_groups() {
    let mut deck = deck();
    let copies = deck.duplicate(0, &ids(&["b", "c"])).unwrap();
    let groups: Vec<_> = copies.iter().map(|id| deck.element(0, id).unwrap().group().unwrap()).collect();
    assert!(groups[0] == groups[1] && groups[0] != "g");
    assert_eq!(deck.element(0, &copies[0]).unwrap().frame().x, 63.0);
}

#[test]
fn the_last_slide_cannot_be_deleted() {
    let mut deck = deck();
    assert_eq!(deck.delete_slide(1).unwrap(), 0);
    assert!(matches!(deck.delete_slide(0), Err(SlideError::LastSlide)));
}

#[test]
fn groups_are_aligned_as_one_thing() {
    let mut deck = deck();
    deck.align(0, &ids(&["b"]), Align::Left).unwrap();
    let x = |deck: &Document, id: &str| deck.element(0, id).unwrap().frame().x;
    assert_eq!((x(&deck, "b"), x(&deck, "c")), (5.0, 27.0));
}

#[test]
fn elements_are_spread_evenly_between_the_outer_two() {
    let boxes = [("a", 0), ("b", 15), ("c", 80)].map(|(id, x)| format!(r#"{{"id":"{id}","type":"shape","x":{x},"y":0,"width":10,"height":10}}"#));
    let mut deck = open(&single(&boxes.join(",")));
    deck.distribute(0, &ids(&["a", "b", "c"]), Spread::Horizontal).unwrap();
    assert_eq!(deck.element(0, "b").unwrap().frame().x, 40.0);
}

#[test]
fn order_moves_one_step_or_to_the_end() {
    let mut deck = deck();
    let order = |deck: &Document| deck.slide(0).unwrap().stacked().iter().map(|element| element.id.to_string()).collect::<String>();
    assert_eq!(order(&deck), "acdb");
    deck.reorder(0, &ids(&["a"]), Order::Forward).unwrap();
    assert_eq!(order(&deck), "cadb");
    deck.reorder(0, &ids(&["b"]), Order::Back).unwrap();
    assert_eq!(order(&deck), "bcad");
}

#[test]
fn typing_in_a_row_is_one_step() {
    let mut deck = deck();
    for text in ["M", "Mộ", "Một"] {
        deck.set_text(0, &"a".into(), text).unwrap();
    }
    deck.close_group();
    deck.set_text(0, &"a".into(), "Một hai").unwrap();
    assert_eq!(deck.undo(), Some(Focus { slide: 0, elements: ids(&["a"]) }));
    assert_eq!(deck.element(0, "a").unwrap().text(), "Một");
    deck.undo();
    assert_eq!(text_of(&deck), DECK);
}

#[test]
fn saving_is_tracked_by_revision() {
    let mut deck = deck();
    assert!(!deck.is_changed());
    deck.add_text(0).unwrap();
    let written = deck.revision();
    deck.add_text(0).unwrap();
    deck.mark_saved(written);
    assert!(deck.is_changed());
    deck.mark_saved(deck.revision());
    assert!(!deck.is_changed());
    deck.mark_unsaved();
    assert!(deck.is_changed());
}

#[test]
fn an_edit_that_changes_nothing_is_not_a_step() {
    let mut deck = deck();
    deck.set_text(0, &"a".into(), "Xem trang chủ nhé").unwrap();
    deck.move_slide(1, 1).unwrap();
    assert!(!deck.can_undo() && !deck.is_changed());
}

#[test]
fn what_cannot_be_drawn_asks_for_the_full_editor() {
    let cases = [
        (r#"{"id":"a","type":"hologram"}"#, Missing::Other),
        (r#"{"id":"a","type":"text","text":"ab","textMarks":[{"start":0,"text":"a","color":"color-mix(in srgb, red, blue)"}]}"#, Missing::Colors),
        (r#"{"id":"a","type":"image","src":"data:image/svg+xml;base64,AAAA"}"#, Missing::Pictures),
        (r#"{"id":"a","type":"image","src":"https://example.com/a.png"}"#, Missing::Pictures),
        (r#"{"id":"a","type":"shape","shapeType":"custom","customPath":"M0 0 ?"}"#, Missing::Shapes),
        (r#"{"id":"a","type":"shape","fill":"color-mix(in srgb, red, blue)"}"#, Missing::Colors),
    ];
    for (element, missing) in cases {
        let Opened::NeedsFullEditor(found) = Document::open(single(element).as_bytes()).unwrap() else { panic!("{element}") };
        assert_eq!(found, [missing], "{element}");
    }
    let conic = DECK.replace("linear-gradient(90deg, #FF0000 0%, #0000FF 100%)", "conic-gradient(red, blue)");
    assert!(matches!(Document::open(conic.as_bytes()).unwrap(), Opened::NeedsFullEditor(found) if found == [Missing::Backgrounds]));
}

#[test]
fn unreadable_files_are_refused() {
    for bytes in ["", "{}", r#"{"presentation":{}}"#, r#"{"presentation":{"slides":[]}}"#, r#"{"presentation":{"slides":[{"elements":[{"type":"text"}]}]}}"#] {
        assert!(Document::open(bytes.as_bytes()).is_err(), "{bytes}");
    }
}

#[test]
fn shapes_have_unique_names() {
    let mut names: Vec<_> = SHAPES.iter().map(|shape| shape.id).collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), SHAPES.len());
}
