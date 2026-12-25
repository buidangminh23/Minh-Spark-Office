use crate::samples::{open, picture, single, DECK};
use crate::{paint_slide, Document, Painter, Pictures, View};
use office_paint::{Fonts, Rect, Surface};
use std::time::Instant;

pub struct Shot {
    pub pixels: Vec<u8>,
    pub width: usize,
}

impl Shot {
    pub fn at(&self, x: usize, y: usize) -> [u8; 3] {
        let start = (y * self.width + x) * 4;
        [self.pixels[start], self.pixels[start + 1], self.pixels[start + 2]]
    }

    pub fn any(&self, xs: std::ops::Range<usize>, ys: std::ops::Range<usize>, wanted: impl Fn([u8; 3]) -> bool) -> bool {
        ys.flat_map(|y| xs.clone().map(move |x| (x, y))).any(|(x, y)| wanted(self.at(x, y)))
    }
}

pub fn is_dark([red, green, blue]: [u8; 3]) -> bool {
    red < 90 && green < 90 && blue < 110
}

pub fn slide(document: &Document, index: usize, width: u32, height: u32) -> Shot {
    let mut pixels = vec![0; (width * height * 4) as usize];
    let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
    let mut surface = Surface::new(&mut pixels, width, height, 1.0);
    let mut painter = Painter { document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut surface };
    paint_slide(&mut painter, index, Rect::new(0.0, 0.0, width as f32, height as f32)).unwrap();
    Shot { pixels, width: width as usize }
}

pub fn elements(json: &str) -> Shot {
    slide(&open(&single(json)), 0, 960, 540)
}

fn canvas(document: &Document, view: &mut View) -> Shot {
    let (width, height) = (1024, 604);
    let mut pixels = vec![0; width * height * 4];
    let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
    let mut surface = Surface::new(&mut pixels, width as u32, height as u32, 1.0);
    view.paint(&mut Painter { document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut surface }).unwrap();
    Shot { pixels, width }
}

#[test]
fn shapes_text_and_tables_land_where_the_web_puts_them() {
    let shot = slide(&open(DECK), 0, 960, 540);
    assert_eq!(shot.at(600, 150), [0, 0, 255]);
    assert_eq!(shot.at(550, 150), [255, 255, 255]);
    assert_eq!(shot.at(835, 135), [0, 255, 0]);
    assert_eq!(shot.at(790, 110), [255, 255, 255]);
    assert_eq!(shot.at(105, 335), [216, 59, 1]);
    assert!(shot.any(104..300, 62..90, |[red, green, blue]| red < 60 && green < 70 && blue < 90));
    assert!(shot.any(104..300, 62..90, |[red, _, blue]| red < 60 && blue > 170));
}

#[test]
fn a_thumbnail_keeps_the_proportions() {
    let shot = slide(&open(DECK), 0, 192, 200);
    assert_eq!(shot.at(120, 46 + 30), [0, 0, 255]);
    assert_eq!((shot.at(5, 5), shot.at(5, 60)), ([0, 0, 0], [255, 255, 255]));
}

#[test]
fn gradient_backgrounds_run_across_the_slide() {
    let shot = slide(&open(DECK), 1, 960, 540);
    assert!(shot.at(5, 270)[0] > 245 && shot.at(955, 270)[2] > 245);
    let middle = shot.at(480, 270);
    assert!((120..136).contains(&middle[0]) && (120..136).contains(&middle[2]));
}

#[test]
fn rotation_and_opacity_go_through_a_layer() {
    let shot = elements(r##"{"id":"a","type":"shape","shapeType":"rectangle","x":25,"y":45,"width":50,"height":10,"fill":"#FF0000","rotation":90,"opacity":0.5}"##);
    let [red, green, blue] = shot.at(480, 60);
    assert!(red == 255 && (126..130).contains(&green) && green == blue);
    assert_eq!(shot.at(300, 270), [255, 255, 255]);
}

#[test]
fn a_stroke_and_a_gradient_fill_are_painted() {
    let shot = elements(r##"{"id":"a","type":"shape","shapeType":"rectangle","x":10,"y":10,"width":50,"height":50,"fillType":"gradient","gradient":"linear-gradient(180deg,#FF0000,#0000FF)","stroke":"#00FF00","strokeWidth":6}"##);
    assert!(shot.at(300, 62)[0] > 230 && shot.at(300, 318)[2] > 230);
    assert_eq!(shot.at(97, 200), [0, 255, 0]);
}

#[test]
fn lines_have_heads_on_the_right_side() {
    let line = r##"{"id":"a","type":"shape","shapeType":"arrow-line","x":10,"y":40,"width":50,"height":20,"stroke":"#000000","strokeWidth":5}"##;
    let shot = elements(line);
    assert_eq!((shot.at(300, 270), shot.at(562, 275)), ([0, 0, 0], [0, 0, 0]));
    assert_eq!(shot.at(98, 275), [255, 255, 255]);
    let turned = elements(&line.replace(r#""strokeWidth""#, r#""flipH":true,"strokeWidth""#));
    assert_eq!((turned.at(110, 275), turned.at(560, 275)), ([0, 0, 0], [255, 255, 255]));
}

fn halves() -> String {
    picture(40, 20, |x, _| if x < 20 { [255, 0, 0, 255] } else { [0, 0, 255, 255] })
}

#[test]
fn pictures_cover_their_box_and_can_be_flipped() {
    let source = halves();
    let image = |extra: &str| elements(&format!(r#"{{"id":"a","type":"image","src":"{source}","x":10,"y":10,"width":20,"height":40{extra}}}"#));
    let shot = image("");
    assert_eq!((shot.at(110, 150), shot.at(275, 150)), ([255, 0, 0], [0, 0, 255]));
    let corner = shot.at(96, 54);
    assert!(corner[1] > 180, "{corner:?}");
    assert_eq!(image(r#","flipH":true"#).at(110, 150), [0, 0, 255]);
    let fitted = image(r#","objectFit":"contain","shapeShadow":false"#);
    assert_eq!((fitted.at(110, 70), fitted.at(110, 162)), ([255, 255, 255], [255, 0, 0]));
    let cropped = image(r#","crop":{"top":0,"right":50,"bottom":0,"left":0}"#);
    assert_eq!((cropped.at(110, 150), cropped.at(275, 150)), ([255, 0, 0], [255, 255, 255]));
    let gray = image(r#","imageAdjust":{"grayscale":100}"#).at(110, 150);
    assert!(gray[0] == gray[1] && gray[1] == gray[2]);
    let masked = image(r#","imageMask":"diamond""#);
    assert_eq!((masked.at(100, 60), masked.at(180, 160)), ([255, 255, 255], [255, 0, 0]));
}

#[test]
fn a_reflection_fades_below_the_picture() {
    let source = halves();
    let shot = elements(&format!(r#"{{"id":"a","type":"image","src":"{source}","x":10,"y":10,"width":20,"height":40,"reflection":true,"borderRadius":0}}"#));
    let (near, far) = (shot.at(110, 275), shot.at(110, 300));
    assert!(near[0] == 255 && near[1] < 180 && far[1] > near[1] && far[1] < 255, "{near:?} {far:?}");
    assert_eq!(shot.at(110, 420), [255, 255, 255]);
}

#[test]
fn a_picture_background_covers_the_slide() {
    let json = single("").replace(r##""type":"solid","value":"#FFFFFF""##, &format!(r#""type":"image","value":"url(\"{}\") center / cover no-repeat""#, halves()));
    let shot = slide(&open(&json), 0, 960, 540);
    assert_eq!((shot.at(5, 5), shot.at(950, 530)), ([255, 0, 0], [0, 0, 255]));
}

#[test]
fn a_box_shadow_shows_only_outside() {
    let shot = elements(r##"{"id":"b","type":"shape","shapeType":"rectangle","x":25,"y":25,"width":20,"height":20,"fill":"#00FF00"},{"id":"a","type":"shape","shapeType":"rectangle","x":20,"y":20,"width":40,"height":40,"fillType":"none","fill":"transparent","stroke":"transparent","shapeShadow":true}"##);
    assert_eq!((shot.at(500, 200), shot.at(300, 200)), ([255, 255, 255], [0, 255, 0]));
    assert!(shot.at(300, 327)[0] < 235 && shot.at(300, 360)[0] == 255);
}

#[test]
fn placeholders_bullets_and_alignment_are_drawn() {
    let empty = elements(r#"{"id":"a","type":"text","x":10,"y":10,"width":50,"height":20}"#);
    assert!(empty.any(100..320, 60..90, |[red, green, blue]| red < 190 && green < 200 && blue < 215));
    let bullet = elements(r#"{"id":"a","type":"text","x":10,"y":10,"width":50,"height":20,"text":"nội dung","isBullet":true}"#);
    assert!(bullet.any(104..122, 60..90, is_dark) && !bullet.any(123..129, 60..90, is_dark) && bullet.any(130..200, 60..90, is_dark));
    let right = elements(r#"{"id":"a","type":"text","x":10,"y":10,"width":50,"height":40,"text":"phải","textAlign":"right","verticalAlign":"bottom"}"#);
    assert!(right.any(520..568, 236..262, is_dark) && !right.any(100..500, 54..270, is_dark));
}

#[test]
fn text_effects_change_the_pixels() {
    let text = |extra: &str| elements(&format!(r#"{{"id":"a","type":"text","x":10,"y":10,"width":50,"height":30,"text":"CHỮ","fontSize":60,"fontWeight":"bold"{extra}}}"#));
    let red = |[red, green, blue]: [u8; 3]| red > 200 && green < 60 && blue < 60;
    assert!(!text("").any(100..400, 60..150, red));
    assert!(text(r##","textGradient":"linear-gradient(90deg,#FF0000,#FF0000)""##).any(100..400, 60..150, red));
    assert!(text(r##","highlight":"#FF0000""##).any(100..400, 60..150, red));
    assert!(text(r##","textOutline":"#FF0000""##).any(100..400, 60..150, |[red, green, blue]| red > green.saturating_add(60) && red > blue.saturating_add(60)));
    assert!(text(r##","textGlow":"#FF0000""##).any(100..400, 60..150, |[red, green, _]| red > green.saturating_add(60)));
}

#[test]
fn footers_numbers_and_watermarks_are_drawn() {
    let extras = r##""slideMaster":{"enabled":true,"headerText":"CÔNG TY","footerText":"Nội bộ","showSlideNumber":true},"watermark":{"enabled":true,"text":"BẢN NHÁP","color":"#FF0000","size":120,"opacity":1},"slides""##;
    let shot = slide(&open(&single("").replace(r#""slides""#, extras)), 0, 960, 540);
    let inked = |[red, _, _]: [u8; 3]| red < 200;
    assert!(shot.any(24..120, 10..30, inked) && shot.any(24..120, 512..530, inked));
    assert!(shot.any(890..940, 510..530, |[red, green, _]| red > 200 && green < 120));
    assert!(shot.any(440..520, 230..310, |[red, green, _]| red > 240 && green < 30));
}

#[test]
fn the_canvas_shows_the_selection_and_the_caret() {
    let mut document = open(DECK);
    let mut view = View::new(&document);
    view.resize(1024.0, 604.0, 1.0);
    let plain = canvas(&document, &mut view);
    assert_eq!((plain.at(3, 3), plain.at(33, 33)), ([230, 230, 230], [255, 255, 255]));
    view.select(vec!["a".into()]);
    let chosen = canvas(&document, &mut view);
    assert_eq!(chosen.at(32 + 96, 32 + 54), [255, 255, 255]);
    assert!(chosen.at(32 + 288, 32 + 54 - 10)[1] < 170);
    let mut fonts = Fonts::new();
    view.begin_text(&mut document, &mut fonts, &"a".into()).unwrap();
    let caret = view.caret(&document, &mut fonts).unwrap().unwrap();
    let editing = canvas(&document, &mut view);
    assert!(is_dark(editing.at(caret.x.ceil() as usize, (caret.y + caret.height / 2.0) as usize)) || is_dark(editing.at(caret.x as usize, (caret.y + caret.height / 2.0) as usize)));
}

fn busy(count: usize, extra: &str) -> Document {
    let source = picture(1600, 900, |x, y| [(x % 256) as u8, (y % 256) as u8, 90, 255]);
    let element = |index: usize| {
        let (x, y) = ((index % 8) * 12 + 2, (index / 8) * 18 + 5);
        let common = format!(r#""id":"e{index}","x":{x},"y":{y},"width":11,"height":16{extra}"#);
        match index % 4 {
            0 => format!(r#"{{{common},"type":"text","text":"Nội dung số {index} của trang chiếu","fontSize":14}}"#),
            1 => format!(r##"{{{common},"type":"shape","shapeType":"star","fill":"#0284C7","stroke":"#000000","text":"Hình"}}"##),
            2 => format!(r#"{{{common},"type":"image","src":"{source}"}}"#),
            _ => format!(r#"{{{common},"type":"table","tableData":[["Tên","Số"],["A","{index}"]],"tableHeaderRow":true}}"#),
        }
    };
    open(&single(&(0..count).map(element).collect::<Vec<_>>().join(",")))
}

#[test]
#[ignore]
fn time_to_paint_a_busy_slide() {
    for (name, extra) in [("plain", ""), ("turned, half clear, shadowed", r#","rotation":12,"opacity":0.6,"shapeShadow":true"#)] {
        let document = busy(40, extra);
        let mut pixels = vec![0; 1920 * 1080 * 4];
        let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
        let mut surface = Surface::new(&mut pixels, 1920, 1080, 1.0);
        let mut painter = Painter { document: &document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut surface };
        let mut times = Vec::new();
        for _ in 0..11 {
            let start = Instant::now();
            paint_slide(&mut painter, 0, Rect::new(0.0, 0.0, 1920.0, 1080.0)).unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        let first = times.remove(0);
        times.sort_by(f64::total_cmp);
        println!("{name}: first {first:.1} ms, then median {:.1} ms, worst {:.1} ms, pictures {} KB", times[5], times[9], pictures.size() / 1024);
    }
}
