use crate::comments::CommentChange;
use crate::design::{background_styles, Effects};
use crate::document::{Aspect, Document};
use crate::element_links::{mail_address, web_address, ElementLink, LinkTarget};
use crate::palette_table::{BRANDS, COLOR_SCHEMES, FONT_PAIRS};
use crate::picture_edits::{PictureChange, RECOLORS};
use crate::samples::{deck, ids, open, picture, single, text_of};
use crate::settings::{HeaderFooter, Master};

fn field(document: &Document, slide: usize, element: &str, key: &str) -> Option<String> {
    document.element(slide, &ids(&[element])[0]).unwrap().fields.raw(key).map(|raw| raw.get().to_owned())
}

fn background(document: &Document, slide: usize) -> String {
    document.slides[slide].fields.raw("background").unwrap().get().to_owned()
}

fn survives(document: &mut Document, before: &str) {
    let after = text_of(document);
    assert_ne!(after, before);
    assert!(document.undo().is_some());
    assert_eq!(text_of(document), before);
    assert!(document.redo().is_some());
    assert_eq!(text_of(document), after);
    assert_eq!(text_of(&open(&after)), after);
}

const STYLED: &str = r##"{"id":"t","type":"text","x":5,"y":5,"width":50,"height":20,"text":"Một hai","fontFamily":"'Segoe UI', sans-serif","textMarks":[{"start":0,"text":"Một","color":"#D83B01"}]},{"id":"s","type":"shape","shapeType":"rectangle","x":5,"y":50,"width":20,"height":20,"fill":"#D83B01"}"##;

#[test]
fn a_theme_recolours_every_slide_and_can_be_undone() {
    let mut deck = deck();
    let before = text_of(&deck);
    let other = crate::themes::themes().iter().find(|theme| theme.id != "office-classic").unwrap();
    deck.set_theme(0, other.id).unwrap();
    assert_eq!(deck.theme_id(), other.id);
    assert!((0..2).all(|slide| background(&deck, slide).contains(other.background)));
    assert!(text_of(&deck).contains(r#""futureSetting":{"depth":1.50"#));
    survives(&mut deck, &before);
}

#[test]
fn colours_fonts_variants_and_effects_follow_the_theme() {
    let mut deck = open(&single(STYLED));
    let before = text_of(&deck);
    let first = deck.look().primary;
    let mut styled = open(&single(&STYLED.replace("#D83B01", &first)));
    let scheme = COLOR_SCHEMES.iter().find(|scheme| scheme.colors[0] != first).unwrap();
    styled.set_color_scheme(0, Some(scheme)).unwrap();
    assert_eq!(field(&styled, 0, "s", "fill").unwrap(), format!("\"{}\"", scheme.colors[0]));
    assert!(field(&styled, 0, "t", "textMarks").unwrap().contains(scheme.colors[0]));
    assert_eq!(styled.override_of("colorSchemeId").as_deref(), Some(scheme.id));
    styled.set_color_scheme(0, None).unwrap();
    assert_eq!(field(&styled, 0, "s", "fill").unwrap(), format!("\"{first}\""));
    deck.set_font_pair(0, &FONT_PAIRS[1]).unwrap();
    assert_eq!(deck.override_of("fonts").as_deref(), Some(FONT_PAIRS[1].id));
    survives(&mut deck, &before);
    deck.set_variant(0, 2).unwrap();
    assert_eq!(deck.override_of("variant").as_deref(), Some("2"));
    deck.set_effects(0, Effects::Intense).unwrap();
    assert_eq!((field(&deck, 0, "s", "glow").as_deref(), field(&deck, 0, "s", "shapeShadow").as_deref()), (Some("true"), Some("true")));
    assert_eq!(field(&deck, 0, "t", "shapeShadow"), None);
}

#[test]
fn a_brand_palette_keeps_words_readable() {
    for (_, colors) in BRANDS {
        let mut deck = deck();
        let before = text_of(&deck);
        deck.set_brand(0, colors).unwrap();
        assert!(background(&deck, 1).contains(colors[4]));
        let look = deck.look();
        assert_eq!((look.primary.as_str(), look.accent.as_str()), (colors[0], colors[2]));
        assert_ne!(look.text, look.background);
        survives(&mut deck, &before);
    }
}

#[test]
fn size_and_background_styles_are_stored_as_the_web_stores_them() {
    let mut deck = deck();
    let before = text_of(&deck);
    deck.set_aspect(Aspect::A4).unwrap();
    assert_eq!(deck.aspect(), Aspect::A4);
    survives(&mut deck, &before);
    let styles = background_styles(&deck.look());
    let (kind, value) = &styles[5];
    deck.set_background_style(0, (*kind, value)).unwrap();
    assert!(background(&deck, 0).contains(r#""type":"gradient""#));
    assert!(styles.iter().all(|(_, value)| crate::background::read_fill(value).is_some()));
    deck.hide_graphics(0, true).unwrap();
    assert!(open(&text_of(&deck)).hides_graphics(0));
}

#[test]
fn words_are_found_and_replaced_everywhere() {
    let mut deck = deck();
    let before = text_of(&deck);
    assert_eq!(deck.find("TRANG CHỦ", false).len(), 1);
    assert!(deck.find("TRANG CHỦ", true).is_empty());
    assert_eq!(deck.replace_all(0, "t", "TT", true).unwrap(), 1);
    deck.undo();
    assert_eq!(deck.replace_all(0, "tên", "Họ tên", false).unwrap(), 1);
    assert!(field(&deck, 0, "d", "tableData").unwrap().contains("Họ tên"));
    survives(&mut deck, &before);
    assert_eq!(deck.replace_all(0, "trang chủ", "trang nhất của chúng ta", false).unwrap(), 1);
    assert!(field(&deck, 0, "a", "textLinks").unwrap().contains("trang nhất của chúng ta"));
}

#[test]
fn replacing_keeps_the_look_of_each_run() {
    let mut deck = open(&single(STYLED));
    deck.replace_all(0, "hai", "hai ba", false).unwrap();
    deck.replace_all(0, "một", "Mười", false).unwrap();
    assert_eq!(field(&deck, 0, "t", "text").as_deref(), Some("\"Mười hai ba\""));
    assert!(field(&deck, 0, "t", "textMarks").unwrap().contains(r#""text":"Mười""#));
}

#[test]
fn header_footer_and_master_settings_round_trip() {
    let mut deck = deck();
    let before = text_of(&deck);
    let wanted = HeaderFooter { shows_number: true, shows_footer: true, footer: "Nội bộ".into(), notes_header: "Dự án".into(), ..deck.header_footer(0) };
    deck.set_header_footer(1, &wanted, false).unwrap();
    assert!(!deck.header_footer(0).shows_number);
    assert_eq!(deck.header_footer(1), wanted);
    survives(&mut deck, &before);
    deck.set_header_footer(0, &wanted, true).unwrap();
    assert!(deck.slides.iter().all(|slide| slide.fields.raw("headerFooter").is_none()));
    assert_eq!(deck.header_footer(1), wanted);
    let master = Master { is_on: true, header: "CÔNG TY".into(), shows_number: true, ..Master::default() };
    deck.set_master(&master).unwrap();
    assert_eq!(open(&text_of(&deck)).master(), master);
}

#[test]
fn sections_and_custom_shows_are_edited() {
    let mut deck = deck();
    let before = text_of(&deck);
    deck.add_section(1).unwrap();
    assert_eq!(deck.sections().len(), 2);
    let added = deck.section_at(1).unwrap();
    assert_eq!((added.name.as_str(), deck.section_at(0)), ("Phần 2", None));
    survives(&mut deck, &before);
    deck.rename_section(1, &added.id, "Kết thúc").unwrap();
    deck.close_sections(1, true).unwrap();
    let section = deck.section_at(1).unwrap();
    assert_eq!((section.name.as_str(), section.is_closed), ("Kết thúc", true));
    deck.remove_sections(1, Some(&added.id)).unwrap();
    assert_eq!((deck.section_at(1), deck.sections().len()), (None, 1));
    deck.save_custom_show(None, "Bản ngắn", &[1]).unwrap();
    let show = deck.custom_shows().remove(0);
    assert_eq!(show.slides, [1]);
    deck.save_custom_show(Some(&show.id), "Bản dài", &[0, 1]).unwrap();
    assert_eq!(deck.custom_shows()[0].name, "Bản dài");
    deck.remove_custom_show(&show.id).unwrap();
    assert!(deck.custom_shows().is_empty());
}

#[test]
fn an_object_links_to_slides_and_safe_addresses_only() {
    assert_eq!(web_address("example.com").as_deref(), Some("https://example.com"));
    assert_eq!((web_address("javascript:alert(1)"), web_address("file:///etc/hosts"), web_address("")), (None, None, None));
    assert_eq!(mail_address("an@example.com").as_deref(), Some("mailto:an@example.com"));
    assert_eq!(mail_address("an"), None);
    let mut deck = deck();
    let before = text_of(&deck);
    let link = ElementLink { target: LinkTarget::Slide("slide-2".into()), tip: "Sang trang".into(), on_hover: false };
    deck.set_link(0, &ids(&["b"]), Some(&link)).unwrap();
    survives(&mut deck, &before);
    let read = ElementLink::of(deck.element(0, &ids(&["b"])[0]).unwrap()).unwrap();
    assert_eq!((deck.link_place(&read.target, 0), &read), (Some(1), &link));
    assert_eq!((deck.link_place(&LinkTarget::Next, 1), deck.link_place(&LinkTarget::Last, 0)), (None, Some(1)));
    deck.set_link(0, &ids(&["b"]), None).unwrap();
    assert_eq!(field(&deck, 0, "b", "link"), None);
}

#[test]
fn comments_are_added_answered_closed_and_removed() {
    let mut deck = deck();
    let before = text_of(&deck);
    deck.add_comment(0, Some(&ids(&["b"])[0]), ("Nguyễn Văn A", "Đổi màu này")).unwrap();
    survives(&mut deck, &before);
    let comments = deck.comments(0);
    assert_eq!((comments.len(), comments[1].element.as_deref()), (2, Some("b")));
    let id = comments[1].remark.id.clone();
    deck.change_comment(0, &id, &CommentChange::Reply { author: "B".into(), text: "Đã đổi".into() }).unwrap();
    deck.change_comment(0, &id, &CommentChange::Done(true)).unwrap();
    let answer = deck.comments(0)[1].clone();
    assert!(answer.is_done);
    deck.change_comment(0, &answer.replies[0].id, &CommentChange::Text("Xong".into())).unwrap();
    assert_eq!(deck.comments(0)[1].replies[0].text, "Xong");
    deck.change_comment(0, &answer.replies[0].id, &CommentChange::Remove).unwrap();
    assert!(deck.comments(0)[1].replies.is_empty());
    deck.change_comment(0, &id, &CommentChange::Remove).unwrap();
    assert_eq!(deck.comment_count(0), 1);
}

#[test]
fn a_picture_is_corrected_cropped_and_put_back() {
    let source = picture(8, 4, |_, _| [255, 0, 0, 255]);
    let mut deck = open(&single(&format!(r#"{{"id":"p","type":"image","x":10,"y":10,"width":40,"height":40,"src":"{source}"}}"#)));
    let (before, id) = (text_of(&deck), ids(&["p"]));
    deck.change_picture(0, &id, &PictureChange::Tone("brightness", 20.0)).unwrap();
    survives(&mut deck, &before);
    deck.change_picture(0, &id, &PictureChange::Recolor(RECOLORS[1].1)).unwrap();
    deck.change_picture(0, &id, &PictureChange::Artistic("pencil")).unwrap();
    deck.change_picture(0, &id, &PictureChange::CropTo(1.0)).unwrap();
    assert!(field(&deck, 0, "p", "imageAdjust").unwrap().contains(r#""artistic":"pencil""#));
    assert!(deck.crop_of(0, &id[0])[1] > 20.0);
    deck.change_picture(0, &id, &PictureChange::Reset).unwrap();
    assert_eq!(text_of(&deck), before);
    let other = picture(2, 2, |_, _| [0, 0, 255, 255]);
    deck.change_picture(0, &id, &PictureChange::Source(other.clone())).unwrap();
    assert!(field(&deck, 0, "p", "src").unwrap().contains(&other));
    assert!(deck.change_picture(0, &id, &PictureChange::Source("https://example.com/a.png".into())).is_err());
}

#[test]
fn every_template_opens_and_draws_here() {
    for template in &crate::TEMPLATES {
        let deck = open(template.content);
        assert!(deck.slide_count() > 1, "{}", template.id);
        for index in 0..deck.slide_count() {
            let shot = crate::paint_tests::slide(&deck, index, 480, 270);
            let first = shot.at(1, 1);
            assert!((0..270).any(|y| (0..480).any(|x| shot.at(x, y) != first)), "{} {index}", template.id);
        }
    }
}
