use crate::color::color;
use crate::dates::{date_text, DEFAULT_DATE};
use crate::document::SLIDE_HEIGHT;
use crate::fields::Fields;
use crate::layer::Layer;
use crate::scene::Scene;
use crate::slide::Slide;
use crate::text::INHERITED_LINE_HEIGHT;
use chrono::Local;
use office_paint::tiny_skia::Transform;
use office_paint::{Alignment, Color, Rect, Surface, TextBlock, TextDetail, TextOptions, TextStyle};

const FONT: &str = "Segoe UI, sans-serif";
const EDGE: f32 = 24.0;
const HEADER_TOP: f32 = 12.0;
const HEADER_COLOR: Color = Color::rgb(100, 116, 139);
const HEADER_RULE: Color = Color::rgb(148, 163, 184).with_alpha(77);
const FOOTER_COLOR: Color = Color::rgb(148, 163, 184);
const FOOTER_RIGHT: f32 = 70.0;
const DATE_COLOR: Color = Color::rgb(30, 36, 48).with_alpha(191);
const NUMBER_COLOR: Color = Color::rgb(216, 59, 1);
const LOGO: (f32, f32) = (120.0, 28.0);
const LOGO_TOP: f32 = 10.0;
const WATERMARK_COLOR: Color = Color::rgb(100, 116, 139);
const UNREADABLE_WATERMARK: Color = Color::rgb(192, 192, 192);
const WATERMARK_ANGLE: f32 = -35.0;
const WATERMARK_SHARE: f32 = 0.7;

#[derive(Default)]
struct Master {
    header: Option<String>,
    footer: Option<String>,
    date: Option<String>,
    logo: bool,
    number: bool,
}

fn master_for(deck: &Fields, slide: &Slide) -> Master {
    let options = slide.fields.get::<Fields>("headerFooter").or_else(|| deck.get("headerFooter"));
    let set = |key: &str| options.as_ref().is_some_and(|options| options.flag(key));
    let on_title = set("hideOnTitle") && slide.fields.text("layout").as_deref() == Some("title");
    if slide.fields.flag("hideBackgroundGraphics") || on_title {
        return Master::default();
    }
    let master = deck.get::<Fields>("slideMaster").filter(|master| master.flag("enabled"));
    let of_master = |key: &str| master.as_ref().and_then(|master| master.text(key));
    let text = |key: &str| options.as_ref().and_then(|options| options.text(key));
    let date = || match text("dateMode").as_deref() {
        Some("fixed") => text("fixedDate"),
        _ => Some(date_text(&Local::now(), text("dateFormat").as_deref().unwrap_or(DEFAULT_DATE))),
    };
    let own_number = options.as_ref().is_some_and(|options| options.raw("showSlideNumber").is_some());
    Master {
        header: of_master("headerText"),
        footer: if set("showFooter") { text("footerText") } else { of_master("footerText") },
        date: if set("showDate") { date() } else { None },
        logo: of_master("logoUrl").is_some(),
        number: if own_number { set("showSlideNumber") } else { master.as_ref().is_some_and(|master| master.flag("showSlideNumber")) },
    }
}

struct Label<'a> {
    text: &'a str,
    size: f32,
    color: Color,
    weight: f32,
    spacing: f32,
    width: Option<f32>,
    align: Alignment,
}

impl Default for Label<'_> {
    fn default() -> Self {
        Self { text: "", size: 10.0, color: FOOTER_COLOR, weight: 400.0, spacing: 0.0, width: None, align: Alignment::Left }
    }
}

impl Label<'_> {
    fn block(&self, scene: &mut Scene, family: &str) -> TextBlock {
        let style = TextStyle { family: family.to_owned(), size: self.size, color: self.color, ..TextStyle::default() };
        let options = TextOptions { width: self.width, align: self.align, line_height: Some(INHERITED_LINE_HEIGHT) };
        scene.fonts.layout_with(self.text, &style, &[], options, TextDetail { weight: Some(self.weight), letter_spacing: self.spacing }, scene.page.scale)
    }
}

pub fn paint_master(scene: &mut Scene, surface: &mut Surface, at: (f32, f32), slide: &Slide) {
    let master = master_for(&scene.document.deck, slide);
    let width = scene.page.width;
    if let Some(text) = &master.header {
        let block = Label { text, size: 11.0, color: HEADER_COLOR, weight: 600.0, spacing: 0.8, width: Some(width - EDGE * 2.0), ..Label::default() }.block(scene, FONT);
        scene.fonts.draw(surface, &block, at.0 + EDGE, at.1 + HEADER_TOP);
        surface.fill(Rect::new(at.0 + EDGE, at.1 + HEADER_TOP + block.height() + 4.0, width - EDGE * 2.0, 1.0), HEADER_RULE);
    }
    if let Some(text) = &master.footer {
        let centred = master.date.is_some();
        let (left, room) = if centred { (width * 0.35, width * 0.3) } else { (EDGE, width - EDGE - FOOTER_RIGHT) };
        let align = if centred { Alignment::Center } else { Alignment::Left };
        let block = Label { text, width: Some(room), align, ..Label::default() }.block(scene, FONT);
        scene.fonts.draw(surface, &block, at.0 + left, at.1 + SLIDE_HEIGHT - HEADER_TOP - block.height());
    }
    if let Some(text) = &master.date {
        let block = Label { text, color: DATE_COLOR, ..Label::default() }.block(scene, FONT);
        scene.fonts.draw(surface, &block, at.0 + width * 0.04, at.1 + SLIDE_HEIGHT * 0.97 - block.height());
    }
    if master.number {
        let text = format!("Trang {}", scene.page.index + 1);
        let block = Label { text: &text, size: 11.0, color: NUMBER_COLOR, weight: 700.0, ..Label::default() }.block(scene, FONT);
        scene.fonts.draw(surface, &block, at.0 + width - EDGE - block.width(), at.1 + SLIDE_HEIGHT - HEADER_TOP - block.height());
    }
    if master.logo {
        paint_logo(scene, surface, at);
    }
    paint_watermark(scene, surface, at);
}

fn paint_logo(scene: &mut Scene, surface: &mut Surface, at: (f32, f32)) {
    let Some(source) = scene.document.deck.raw("slideMaster").and_then(|raw| scene.pictures.source_of(raw, || Fields::parse(raw.get()).ok()?.raw("logoUrl").cloned())) else { return };
    let Some(picture) = scene.pictures.get(&source, None, LOGO.0, scene.page.scale) else { return };
    let (width, height) = (LOGO.1 * picture.natural.0 / picture.natural.1, LOGO.1);
    let shrink = (LOGO.0 / width).min(1.0);
    let (box_width, shown) = (width.min(LOGO.0), (width * shrink, height * shrink));
    let left = at.0 + scene.page.width - EDGE - box_width;
    surface.image(&picture.bitmap, Rect::new(left, at.1 + LOGO_TOP + (height - shown.1) / 2.0, shown.0, shown.1), Transform::identity(), 1.0);
}

fn paint_watermark(scene: &mut Scene, surface: &mut Surface, at: (f32, f32)) {
    let Some(raw) = scene.document.deck.raw("watermark") else { return };
    let Some(mark) = Fields::parse(raw.get()).ok().filter(|mark| mark.flag("enabled")) else { return };
    let opacity = mark.number("opacity").unwrap_or(0.15).clamp(0.02, 1.0) as f32;
    let middle = (at.0 + scene.page.width / 2.0, at.1 + SLIDE_HEIGHT / 2.0);
    let turn = if mark.text("layout").as_deref() == Some("horizontal") { 0.0 } else { WATERMARK_ANGLE };
    let spin = Transform::from_rotate_at(turn, middle.0, middle.1);
    if mark.text("kind").as_deref() == Some("image") {
        let Some(source) = scene.pictures.source_of(raw, || mark.raw("image").cloned()) else { return };
        let Some(picture) = scene.pictures.get(&source, None, scene.page.width * WATERMARK_SHARE, scene.page.scale) else { return };
        let shrink = (scene.page.width * WATERMARK_SHARE / picture.natural.0).min(SLIDE_HEIGHT * WATERMARK_SHARE / picture.natural.1).min(1.0);
        let (width, height) = (picture.natural.0 * shrink, picture.natural.1 * shrink);
        return surface.image(&picture.bitmap, Rect::new(middle.0 - width / 2.0, middle.1 - height / 2.0, width, height), spin, opacity);
    }
    let Some(text) = mark.text("text").map(|text| text.trim().to_owned()).filter(|text| !text.is_empty()) else { return };
    let ink = mark.text("color").map_or(WATERMARK_COLOR, |text| color(&format!("#{}", text.trim().trim_start_matches('#'))).unwrap_or(UNREADABLE_WATERMARK));
    let size = mark.number("size").unwrap_or(48.0).round().clamp(8.0, 400.0) as f32;
    let family = mark.text("font").unwrap_or_else(|| "Segoe UI".to_owned());
    let block = Label { text: &text, size, color: ink, weight: 800.0, spacing: 2.0, ..Label::default() }.block(scene, &format!("{family}, Arial, sans-serif"));
    let mut layer = Layer::exact(Rect::new(0.0, 0.0, block.width(), block.height()), surface.scale());
    layer.draw(|surface, origin| scene.fonts.draw(surface, &block, origin.0, origin.1));
    layer.put(surface, (middle.0 - block.width() / 2.0, middle.1 - block.height() / 2.0), spin, opacity);
}
