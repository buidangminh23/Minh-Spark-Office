use crate::*;
use lopdf::{dictionary, Dictionary, Object, Stream};
use serde_json::{json, Value};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::Duration;

const PAPER: (f32, f32) = (300.0, 400.0);

fn sample(pages: usize) -> Vec<u8> {
    let mut document = lopdf::Document::with_version("1.4");
    let root = document.new_object_id();
    let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let mut kids = Vec::new();
    for number in 1..=pages {
        let words = format!("1 0 0 rg 0 0 30 40 re f BT 0 g /F1 20 Tf 50 300 Td (Page {number}) Tj 0 -30 Td [(Sec) -20 (ond) -600 (line)] TJ ET");
        let drawn = document.add_object(Stream::new(Dictionary::new(), words.into_bytes()));
        kids.push(document.add_object(dictionary! { "Type" => "Page", "Parent" => root, "Contents" => drawn }));
    }
    let link = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link", "Rect" => vec![0.into(), 0.into(), 9.into(), 9.into()], "Dest" => vec![Object::Reference(*kids.last().unwrap()), "Fit".into()] });
    document.get_dictionary_mut(kids[0]).unwrap().set("Annots", vec![Object::Reference(link)]);
    let kids: Vec<Object> = kids.into_iter().map(Object::Reference).collect();
    let resources = dictionary! { "Font" => dictionary! { "F1" => font } };
    document.set_object(root, dictionary! { "Type" => "Pages", "Count" => pages as i64, "Kids" => kids, "Resources" => resources, "MediaBox" => vec![0.into(), 0.into(), 300.into(), 400.into()] });
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => root });
    document.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

fn content(file: &[u8]) -> Vec<u8> {
    use base64::prelude::{Engine, BASE64_STANDARD};
    let url = format!("data:application/pdf;base64,{}", BASE64_STANDARD.encode(file));
    json!({ "kind": "pdf", "pdfDataUrl": url, "pageCount": 3, "comments": [{ "id": "c", "author": "A", "text": "Ghi chú", "createdAt": 5, "resolved": true, "quote": "q" }], "later": { "kept": 1 } }).to_string().into_bytes()
}

fn open(bytes: &[u8]) -> Document {
    match Document::open(bytes).unwrap() {
        Opened::Ready(document) => document,
        Opened::NeedsFullEditor => panic!("not opened"),
    }
}

fn texts(file: &[u8]) -> Vec<String> {
    let document = open(&content(file));
    page_texts(document.file(), &(0..document.pages().len()).collect::<Vec<_>>()).unwrap()
}

fn sizes(file: &[u8]) -> Vec<(f32, f32)> {
    open(&content(file)).pages().to_vec()
}

fn dot(picture: &Picture, x: u32, y: u32) -> [u8; 4] {
    picture.pixels[((y * picture.request.area.width + x) * 4) as usize..][..4].try_into().unwrap()
}

fn first_words(file: &[u8]) -> Vec<String> {
    texts(file).iter().map(|text| text.lines().next().unwrap_or_default().to_owned()).collect()
}

#[test]
fn content_survives_a_round_trip() {
    let mut document = open(&content(&sample(3)));
    document.add_comment(&PdfComment { author: "B".into(), text: "Mới".into(), created_at: 9 });
    let written: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert_eq!(written["later"]["kept"], 1);
    assert_eq!(written["comments"][1]["quote"], "q");
    assert_eq!(written["comments"][0]["id"], "cmt-9");
    assert_eq!(*open(&document.bytes().unwrap()).file(), sample(3));
}

#[test]
fn a_file_that_cannot_be_read_goes_to_the_full_editor() {
    assert!(matches!(Document::open(br#"{"kind":"pdf"}"#), Ok(Opened::NeedsFullEditor)));
    assert!(matches!(Document::open(&content(b"%PDF-1.4 nothing")), Ok(Opened::NeedsFullEditor)));
    assert!(Document::open(b"{").is_err());
}

#[test]
fn words_come_out_in_lines() {
    assert_eq!(texts(&sample(2)), ["Page 1\nSecond line", "Page 2\nSecond line"]);
}

#[test]
fn pages_turn_and_the_file_remembers() {
    let turned = rotate(&sample(3), 90, &[1]).unwrap();
    assert_eq!(sizes(&turned), [PAPER, (PAPER.1, PAPER.0), PAPER]);
    assert_eq!(sizes(&rotate(&turned, 270, &[1]).unwrap()), [PAPER; 3]);
    assert_eq!(rotate(&sample(1), 90, &[4]), Err(PdfError::NoSuchPage(5)));
}

#[test]
fn removed_pages_are_really_gone() {
    let left = delete(&sample(3), &[2]).unwrap();
    assert_eq!(first_words(&left), ["Page 1", "Page 2"]);
    let raw = lopdf::Document::load_mem(&left).unwrap();
    assert_eq!(raw.objects.values().filter(|object| object.as_dict().is_ok_and(|found| found.has_type(b"Page"))).count(), 2);
    assert!(!raw.objects.values().any(|object| object.as_dict().is_ok_and(|found| found.has_type(b"Annot"))));
    assert_eq!(delete(&sample(2), &[0, 1]), Err(PdfError::NothingLeft));
}

#[test]
fn ranges_become_files() {
    let ranges = page_ranges("1-2, 3", 3).unwrap();
    assert_eq!(ranges.iter().map(|range| range.label.as_str()).collect::<Vec<_>>(), ["1-2", "3"]);
    assert_eq!(first_words(&extract(&sample(3), &ranges[1].pages).unwrap()), ["Page 3"]);
    assert_eq!(unique_pages(&page_ranges("3;1-2;2", 3).unwrap()), [0, 1, 2]);
    assert_eq!(page_ranges(" ", 3), Err(PdfError::NoRange));
    for wrong in ["0", "4", "2-1", "a", "1-"] {
        assert!(matches!(page_ranges(wrong, 3), Err(PdfError::BadRange { .. })), "{wrong}");
    }
}

#[test]
fn files_join_with_their_own_paper() {
    let joined = merge(&sample(2), &[rotate(&sample(1), 90, &[0]).unwrap(), sample(1)]).unwrap();
    assert_eq!(first_words(&joined), ["Page 1", "Page 2", "Page 1", "Page 1"]);
    assert_eq!(sizes(&joined), [PAPER, PAPER, (PAPER.1, PAPER.0), PAPER]);
    assert_eq!(merge(&sample(1), &[b"no".to_vec()]), Err(PdfError::MergedFile { file: 2, locked: false }));
}

#[test]
fn margins_follow_the_seen_direction() {
    let margins = Margins { top: 100.0, ..Margins::default() };
    let cut = crop(&rotate(&sample(1), 90, &[0]).unwrap(), margins, &[0]).unwrap();
    assert_eq!(sizes(&cut), [(400.0, 200.0)]);
    assert_eq!(crop(&sample(1), Margins::default(), &[0]), Err(PdfError::NoMargin));
    assert_eq!(crop(&sample(1), Margins { left: 280.0, ..margins }, &[0]), Err(PdfError::MarginTooWide(1)));
}

#[test]
fn new_pages_land_after_the_current_one() {
    let longer = insert_blank(&rotate(&sample(2), 90, &[0]).unwrap(), 0).unwrap();
    assert_eq!(first_words(&longer), ["Page 1", "", "Page 2"]);
    assert_eq!(sizes(&longer)[1], (400.0, 300.0));
}

#[test]
fn an_image_becomes_a_page() {
    let mut picture = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(100, 50, image::Rgba([0, 0, 255, 255])).write_to(&mut picture, image::ImageFormat::Png).unwrap();
    let longer = insert_image(&sample(1), picture.get_ref(), 0).unwrap();
    let page = paint_page(Arc::new(longer), 1, 72.0).unwrap();
    assert_eq!((dot(&page, 150, 200), dot(&page, 150, 100)), ([0, 0, 255, 255], [255; 4]));
    assert_eq!(insert_image(&sample(1), b"nothing", 0), Err(PdfError::BadImage));
}

#[test]
fn numbers_are_written_on_every_page() {
    for turned in [0, 90, 180, 270] {
        let file = number_pages(&rotate(&sample(2), turned, &[0, 1]).unwrap(), NumberPlace::BottomRight, NumberFormat::OfTotal).unwrap();
        assert!(texts(&file)[1].ends_with("2 / 2"), "{turned}: {:?}", texts(&file));
        let page = paint_page(Arc::new(file), 0, 72.0).unwrap();
        let (width, height) = (page.request.width, page.request.height);
        let inked = (width - 60..width - 20).flat_map(|x| (height - 40..height - 20).map(move |y| (x, y))).any(|(x, y)| dot(&page, x, y)[0] < 120);
        assert!(inked, "{turned}");
    }
}

#[test]
fn properties_keep_vietnamese() {
    let wanted = Properties { title: "Hồ sơ".into(), author: "An".into(), subject: String::new(), keywords: "thép, ống".into() };
    assert_eq!(Properties::read(&wanted.write(&sample(1)).unwrap()).unwrap(), wanted);
}

#[test]
fn packing_never_grows_a_file() {
    let smaller = compress(&sample(9)).unwrap().unwrap();
    assert!(smaller.len() < sample(9).len());
    assert_eq!(first_words(&smaller).len(), 9);
    assert_eq!(compress(&smaller).unwrap().map(|again| again.len() < smaller.len()), None);
}

#[test]
fn a_blank_document_has_one_page() {
    let document = Document::blank().unwrap();
    assert_eq!(document.pages(), [(595.28, 841.89)]);
    assert_eq!(open(&document.bytes().unwrap()).pages().len(), 1);
}

#[test]
fn the_studio_paints_the_wanted_part() {
    let (sender, receiver) = channel();
    let studio = Studio::new(Arc::new(sample(2)), move |request, picture| sender.send((request, picture)).unwrap()).unwrap();
    let whole = Area { left: 0, top: 0, width: 300, height: 400 };
    let upright = Request { page: 0, width: 300, height: 400, turn: Turn::None, area: whole };
    let corner = Request { area: Area { left: 0, top: 350, width: 60, height: 50 }, ..upright };
    let turned = Request { width: 400, height: 300, turn: Turn::Right, area: Area { left: 0, top: 0, width: 400, height: 300 }, ..upright };
    studio.want(vec![upright, corner, turned, Request { page: 9, ..upright }]);
    let next = || receiver.recv_timeout(Duration::from_secs(20)).unwrap().1;
    let red = [255, 0, 0, 255];
    let picture = next().unwrap();
    assert_eq!((dot(&picture, 5, 395), dot(&picture, 5, 5)), (red, [255; 4]));
    let picture = next().unwrap();
    assert_eq!((dot(&picture, 5, 45), dot(&picture, 45, 45)), (red, [255; 4]));
    assert_eq!(dot(&next().unwrap(), 5, 5), red);
    assert!(next().is_none());
}

#[test]
fn the_view_keeps_its_place() {
    let mut view = View::new(&[PAPER; 50]);
    view.resize(648.0, 500.0);
    assert_eq!((view.zoom(), view.is_fitted(), view.current()), (100.0, true, 0));
    view.go_to(20);
    assert_eq!((view.current(), view.spots()[0].page), (20, 20));
    view.set_zoom(Some(50.0));
    assert_eq!(view.current(), 20);
    view.set_turn(Turn::Right);
    assert_eq!(view.current(), 20);
    view.scroll_to(0.0, f32::MAX);
    assert_eq!(view.current(), 49);
    view.show_pages(&[PAPER; 2]);
    assert!(view.current() < 2 && !view.spots().is_empty());
}

#[test]
fn large_pages_are_painted_in_part() {
    let mut view = View::new(&[(2000.0, 3000.0)]);
    view.resize(800.0, 600.0);
    view.set_zoom(Some(200.0));
    view.scroll_to(1000.0, 2000.0);
    let spot = view.spots()[0];
    let request = view.request(spot, 2.0);
    assert!(request.area.width < 3000 && request.area.holds(&view.seen(spot, 2.0)));
}
