use crate::samples::{deck, ids, open, picture, single, text_of};
use crate::*;
use office_paint::Color;
use std::collections::HashMap;

const WHITE: [u8; 4] = [255; 4];

fn opened(elements: &str) -> Document {
    open(&single(elements))
}

fn field(document: &Document, id: &str, key: &str) -> Option<String> {
    document.element(0, id).unwrap().fields.raw(key).map(|raw| raw.get().to_owned())
}

fn again(document: &Document) -> Document {
    open(&text_of(document))
}

#[test]
fn a_new_layout_keeps_typed_words_and_drops_samples() {
    let mut document = Document::new(Aspect::Wide, "office-classic").unwrap();
    let index = document.add_slide(0, Layout::TwoContent).unwrap();
    let elements = document.slide(index).unwrap().elements.clone();
    document.set_text(index, &elements[0].id, "Tiêu đề của tôi").unwrap();
    document.set_text(index, &elements[1].id, "Ý thứ nhất").unwrap();
    document.close_group();
    let before = text_of(&document);
    document.change_layout(index, Layout::TitleContent).unwrap();
    let changed = again(&document);
    let words: Vec<String> = changed.slide(index).unwrap().elements.iter().map(|element| element.text()).collect();
    assert_eq!(words, ["Tiêu đề của tôi", "Ý thứ nhất"]);
    assert_eq!((changed.layout_of(index), changed.slide(index).unwrap().elements[1].frame().width), (Some(Layout::TitleContent), 84.0));
    document.undo();
    assert_eq!(text_of(&document), before);
    document.change_layout(index, Layout::Blank).unwrap();
    assert_eq!(document.slide(index).unwrap().elements.len(), 2);
    document.change_layout(index, Layout::TitleOnly).unwrap();
    assert_eq!(document.layout_of(index), Some(Layout::TitleOnly));
}

#[test]
fn objects_are_listed_from_the_top_named_and_hidden() {
    let mut document = deck();
    let rows = document.object_rows(0);
    assert_eq!((rows[0].id.as_ref(), rows.last().unwrap().named.as_deref()), ("b", Some("Xem trang chủ nhé")));
    let shape = ids(&["b"])[0].clone();
    document.rename_object(0, &shape, "Khối xanh").unwrap();
    assert_eq!(document.object_rows(0)[0].named.as_deref(), Some("Khối xanh"));
    document.hide_objects(0, Some(&shape), true).unwrap();
    assert!(again(&document).object_rows(0)[0].is_hidden);
    document.hide_objects(0, None, true).unwrap();
    assert!(document.object_rows(0).iter().all(|row| row.is_hidden));
    document.hide_objects(0, None, false).unwrap();
    assert_eq!(field(&document, "b", "hidden"), None);
    document.rename_object(0, &shape, "").unwrap();
    assert_eq!((field(&document, "b", "name"), document.object_rows(0)[0].kind), (None, "Hình"));
}

#[test]
fn merging_restyles_the_shape_like_the_web_editor() {
    let mut document = deck();
    let all = ids(&["b", "a"]);
    for (merge, shape, fill) in [(ShapeMerge::Union, "rounded-rectangle", "#0284C7"), (ShapeMerge::Combine, "callout", "#7C3AED"), (ShapeMerge::Intersect, "diamond", "#7C3AED"), (ShapeMerge::Subtract, "star", "#7C3AED")] {
        document.merge_shape(0, &all[0], merge).unwrap();
        assert_eq!((field(&document, "b", "shapeType"), field(&document, "b", "fill")), (Some(format!("\"{shape}\"")), Some(format!("\"{fill}\""))));
    }
    let before = document.revision();
    document.merge_shape(0, &all[1], ShapeMerge::read("fragment").unwrap()).unwrap();
    assert_eq!(document.revision(), before);
}

#[test]
fn a_font_is_replaced_in_boxes_and_in_runs() {
    let mut document = opened(r#"{"id":"a","type":"text","x":1,"y":1,"width":9,"height":9,"text":"Một hai","fontFamily":"'Arial', sans-serif","textMarks":[{"start":0,"text":"Một","fontFamily":"Calibri"}]},{"id":"b","type":"text","x":1,"y":1,"width":9,"height":9,"text":"Ba"}"#);
    assert_eq!(document.used_fonts(), ["Arial", "Calibri", "Segoe UI"]);
    assert_eq!(document.replace_font(0, "Calibri", "Tahoma").unwrap(), 1);
    assert_eq!(field(&document, "a", "fontFamily").unwrap(), "\"'Arial', sans-serif\"");
    assert_eq!(document.replace_font(0, "Arial", "Verdana").unwrap(), 1);
    assert_eq!(again(&document).used_fonts(), ["Segoe UI", "Tahoma", "Verdana"]);
    assert_eq!(document.replace_font(0, "Arial", "Verdana").unwrap(), 0);
}

#[test]
fn numbering_glow_and_outline_are_kept_the_web_way() {
    let mut document = deck();
    let words = ids(&["a"]);
    document.format_all(0, &words, &[TextChange::Numbering("A."), TextChange::Glow(Some(Color::rgb(34, 211, 238))), TextChange::Outline(Some(Color::BLACK))]).unwrap();
    let kept = |document: &Document| ["isBullet", "bulletStyle", "fieldFormat", "textGlow", "textOutline"].map(|key| field(document, "a", key).unwrap_or_default());
    assert_eq!(kept(&again(&document)), ["true", "\"number\"", "\"A.\"", "\"#22D3EE\"", "\"#000000\""]);
    document.format_all(0, &words, &[TextChange::Glow(None), TextChange::Outline(None)]).unwrap();
    assert_eq!((field(&document, "a", "textGlow"), field(&document, "a", "textOutline")), (None, None));
}

#[test]
fn an_animation_is_copied_to_another_object() {
    let mut document = deck();
    let (from, to) = (ids(&["a"]), ids(&["b"]));
    assert!(document.animation_brush(0, &to[0]).is_none());
    let brush = document.animation_brush(0, &from[0]).unwrap();
    assert!(!document.paint_animation(0, &from, &brush).unwrap());
    assert!(document.paint_animation(0, &to, &brush).unwrap());
    let rows = again(&document).animation_rows(0);
    assert_eq!(rows.iter().map(|row| (row.element.as_ref(), row.kind.as_str())).collect::<Vec<_>>(), [("a", "fade"), ("b", "fade")]);
    assert_ne!(rows[0].id, rows[1].id);
    assert!(field(&document, "b", "animation").unwrap().contains("fade"));
}

#[test]
fn cards_are_added_and_their_contents_edited() {
    let mut document = deck();
    let code = document.add_code(0).unwrap();
    document.set_code(0, &code, &Code { language: "python".into(), content: "print(1)".into() }).unwrap();
    assert_eq!(Code::of(document.element(0, &code).unwrap()).unwrap().content, "print(1)");
    let countdown = document.add_countdown(0).unwrap();
    assert!(field(&document, &countdown, "countdownData").unwrap().contains(r#""duration":300,"remaining":300,"running":false"#));
    document.set_countdown(0, &countdown, &Countdown { title: "Nghỉ".into(), seconds: 90.0 }).unwrap();
    assert_eq!(Countdown::of(document.element(0, &countdown).unwrap()).unwrap().seconds, 90.0);
    let poll = document.add_poll(0).unwrap();
    let mut wanted = Poll::of(document.element(0, &poll).unwrap()).unwrap();
    assert_eq!((wanted.options.len(), wanted.shows_code), (3, true));
    wanted.options.remove(1);
    wanted.options.push(PollOption { text: "Khác".into(), ..PollOption::default() });
    document.set_poll(0, &poll, &wanted).unwrap();
    let kept = field(&document, &poll, "pollData").unwrap();
    assert!(kept.contains(r#""type":"multiple""#), "{kept}");
    let options = Poll::of(again(&document).element(0, &poll).unwrap()).unwrap().options;
    assert_eq!(options.iter().map(|option| (option.text.as_str(), option.votes)).collect::<Vec<_>>(), [("Tối ưu trải nghiệm AI offline", 42.0), ("Bảo mật dữ liệu tuyệt đối & Cloud Sync", 35.0), ("Khác", 0.0)]);
    assert_eq!((options[0].id.as_deref(), options[1].id.as_deref(), options[2].id.is_some()), (Some("opt_1"), Some("opt_3"), true));
}

#[test]
fn a_zoom_points_at_another_slide() {
    let mut document = Document::new(Aspect::Wide, "office-classic").unwrap();
    document.add_slide(0, Layout::TitleContent).unwrap();
    let zoom = document.add_zoom(0).unwrap();
    let element = document.element(0, &zoom).unwrap().clone();
    assert_eq!(document.zoom_target(&element), Some(1));
    assert!(element.fields.text("zoomSlideTitle").unwrap().starts_with("Tiêu đề trang chiếu"));
    document.set_zoom(0, &zoom, 0).unwrap();
    assert_eq!(document.zoom_target(document.element(0, &zoom).unwrap()), Some(0));
}

#[test]
fn codes_files_and_signatures_match_the_stored_format() {
    let mut document = deck();
    assert!(document.add_qr(0, "data:image/png;base64,AAAA").is_err());
    let qr = document.add_qr(0, &picture(8, 8, |_, _| WHITE)).unwrap();
    assert!((document.element(0, &qr).unwrap().frame().height - 35.555).abs() < 0.01);
    let file = document.add_object(0, &Attached { name: "Báo giá.xlsx", kind: "", url: "data:;base64,AA==", size: 1 }).unwrap();
    assert_eq!(field(&document, &file, "objectData").unwrap(), r#"{"name":"Báo giá.xlsx","mime":"application/octet-stream","url":"data:;base64,AA==","size":1,"displayAsIcon":true}"#);
    let line = document.add_signature(0).unwrap();
    assert!(document.element(0, &line).unwrap().text().ends_with("___\nNgười ký: "));
    assert_eq!(again(&document).slide(0).unwrap().elements.len(), 8);
}

#[test]
fn a_watermark_is_set_changed_and_turned_off() {
    let mut document = deck();
    document.set_watermark(None).unwrap();
    assert!(!document.can_undo());
    let words = Watermark { size: 900.0, ..Watermark::default() };
    document.set_watermark(Some(&words)).unwrap();
    assert_eq!(again(&document).watermark().unwrap(), Watermark { size: 400.0, ..Watermark::default() });
    assert!(text_of(&document).contains(r##""color":"#475569""##));
    document.set_watermark(Some(&Watermark { mark: Mark::Picture(picture(2, 2, |_, _| WHITE)), ..Watermark::default() })).unwrap();
    assert!(matches!(document.watermark().unwrap().mark, Mark::Picture(_)));
    assert!(document.set_watermark(Some(&Watermark { mark: Mark::Text("  ".into()), ..Watermark::default() })).is_err());
    document.set_watermark(None).unwrap();
    assert!(document.watermark().is_none() && text_of(&document).contains(r#""enabled":false"#));
}

#[test]
fn pictures_are_pasted_cleared_and_collected() {
    let dot = |x: u32, y: u32| if (3..7).contains(&x) && (3..7).contains(&y) { [200, 20, 20, 255] } else { WHITE };
    let source = picture(10, 10, dot);
    let mut document = deck();
    let id = document.paste_picture(0, ("Ảnh dán", &source)).unwrap();
    let frame = document.element(0, &id).unwrap().frame();
    assert_eq!((frame.width, frame.height, frame.y), (50.0, 80.0, 10.0));
    let swaps = HashMap::from([(source.clone(), without_backdrop(&source).unwrap())]);
    assert_eq!(document.swap_sources(0, Some(std::slice::from_ref(&id)), (&swaps, true)).unwrap(), 1);
    let cleared = document.element(0, &id).unwrap().fields.text("src").unwrap();
    let pixels = crate::pictures::decoded(&cleared).unwrap().into_rgba8();
    assert_eq!((pixels.get_pixel(0, 0).0[3], pixels.get_pixel(4, 4).0[3]), (0, 255));
    assert_eq!(document.element(0, &id).unwrap().fields.text("originalSrc"), Some(source.clone()));
    let first = document.add_album(0, &[("Biển.png".into(), source.clone()), ("Núi.png".into(), source)]).unwrap();
    let page = document.slide(first).unwrap();
    assert_eq!((first, document.slide_count(), page.elements[0].text(), page.elements[1].frame().height), (1, deck().slide_count() + 2, "Biển".to_owned(), 72.0));
    document.undo();
    assert_eq!(document.slide_count(), deck().slide_count());
}

#[test]
fn large_pictures_shrink_and_small_ones_stay() {
    let noise = |x: u32, y: u32| [(x * 7 + y * 13) as u8, (x * y) as u8, (x * 31) as u8, 255];
    let (large, small) = (picture(400, 300, noise), picture(2, 2, |_, _| WHITE));
    assert!(compressed(&small, 1600).is_none());
    let mut document = deck();
    let id = document.paste_picture(0, ("a", &large)).unwrap();
    document.paste_picture(0, ("b", &small)).unwrap();
    assert_eq!((document.picture_sources(None).len(), document.picture_sources(Some((0, std::slice::from_ref(&id)))).len()), (2, 1));
    let swaps = HashMap::from([(large.clone(), compressed(&large, 100).unwrap())]);
    assert_eq!(document.swap_sources(0, None, (&swaps, false)).unwrap(), 1);
    let shrunk = document.element(0, &id).unwrap().fields.text("src").unwrap();
    assert_eq!((shrunk.len() < large.len(), crate::pictures::size_of(&shrunk)), (true, Some((100, 75))));
}

#[test]
fn a_logo_gives_the_brand_colors() {
    let logo = picture(60, 30, |x, _| if x < 30 { [200, 16, 46, 255] } else if x < 45 { [0, 60, 160, 255] } else { WHITE });
    let colors = logo_colors(&logo).unwrap();
    assert_eq!((colors[0].as_str(), colors[1].as_str(), colors[4].as_str()), ("#C8102E", "#003CA0", "#F8FAFC"));
    assert!(logo_colors(&picture(4, 4, |_, _| WHITE)).is_none());
}
