use super::tools::tool_row;
use super::view_tools::Cover;
use crate::app::App;
use crate::{Popup, PopupRow};
use office_paint::{Color, Fonts, Rect, Surface};
use office_slide::{paint_marked, paint_overlaid, Compared, Document, Painter, SlideError};
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer};

const OLD: Color = Color::rgb(239, 68, 68);
const NEW: Color = Color::rgb(34, 197, 94);
const LARGEST_SIDE: u32 = 8192;
const NAME_LETTERS: usize = 40;

struct Sides {
    before: Image,
    after: Image,
    compared: Compared,
}

fn title_of(document: &Document, slide: usize) -> Option<String> {
    let titled = document.slide(slide).ok()?.elements.iter().find(|element| element.fields.flag("isTitle"))?.text();
    let words: String = titled.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_LETTERS).collect();
    (!words.is_empty()).then_some(words)
}

impl App {
    pub(super) fn compare_tool(&self, name: &str, given: &str) -> bool {
        let slides = self.slides();
        match (name, given) {
            ("compare", "") => {
                self.end_text();
                self.cover_with(if slides.get_comparing() { Cover::Nothing } else { Cover::Compare });
                self.show_deck();
            }
            ("compare", "over" | "beside") => {
                slides.set_overlaid(given == "over");
                self.show_compared();
            }
            ("compare", slide) => self.pick_slide(slide.parse().unwrap_or_default()),
            _ => return false,
        }
        true
    }

    fn slide_name(&self, document: &Document, slide: usize) -> String {
        let number = (slide + 1).to_string();
        self.text.fill("Trang {0}: {1}", &[&number, &title_of(document, slide).unwrap_or_else(|| format!("Slide {number}"))])
    }

    pub(super) fn compare_rows(&self, popup: Popup) -> Vec<PopupRow> {
        if popup != Popup::SlideCompared {
            return Vec::new();
        }
        let row = |deck: &super::Deck, slide: usize| tool_row(&self.slide_name(&deck.document, slide), &format!("compare:{slide}"), slide == deck.view.slide());
        self.with_deck(|deck| (0..deck.document.slide_count()).map(|slide| row(deck, slide)).collect()).unwrap_or_default()
    }

    pub(super) fn picture_of(&self, (width, height): (f32, f32), draw: impl FnOnce(&mut Surface, Rect) -> Result<(), SlideError>) -> Result<Image, SlideError> {
        let scale = self.home.window().scale_factor();
        let side = |length: f32| ((length * scale).round() as u32).clamp(1, LARGEST_SIDE);
        let mut pixels = SharedPixelBuffer::<Rgba8Pixel>::new(side(width), side(height));
        let (across, down) = (pixels.width(), pixels.height());
        draw(&mut Surface::new(pixels.make_mut_bytes(), across, down, scale), Rect::new(0.0, 0.0, width, height))?;
        Ok(Image::from_rgba8(pixels))
    }

    fn sides(&self, (now, fonts): (&Document, &mut Fonts), slide: usize, is_overlaid: bool) -> Result<Sides, SlideError> {
        let size = self.slides_screen.compared.get();
        let before = now.as_opened();
        let compared = before.as_ref().map(|before| now.compared(before, slide)).transpose()?.unwrap_or_default();
        let mut pictures = self.slides_screen.pictures.borrow_mut();
        let old = before.as_ref().zip(compared.before);
        let marked: &[_] = if old.is_some() { &compared.changed } else { &[] };
        let after = self.picture_of(size, |surface, area| {
            let mut painter = Painter { document: now, fonts, pictures: &mut pictures, surface };
            match old.filter(|_| is_overlaid) {
                Some((before, _)) => paint_overlaid(&mut painter, slide, area, (before, (OLD, NEW))),
                None => paint_marked(&mut painter, slide, area, (marked, NEW)),
            }
        })?;
        let Some((document, place)) = old.filter(|_| !is_overlaid) else { return Ok(Sides { before: Image::default(), after, compared }) };
        let gone = [compared.changed.as_slice(), compared.removed.as_slice()].concat();
        let before = self.picture_of(size, |surface, area| paint_marked(&mut Painter { document, fonts, pictures: &mut pictures, surface }, place, area, (&gone, OLD)))?;
        Ok(Sides { before, after, compared })
    }

    pub(super) fn show_compared(&self) {
        let slides = self.slides();
        if !slides.get_comparing() {
            slides.set_compared_before(Image::default());
            return slides.set_compared_after(Image::default());
        }
        let is_overlaid = slides.get_overlaid();
        let told = self.with_type(|deck, fonts| {
            let slide = deck.view.slide();
            (self.slide_name(&deck.document, slide), self.sides((&deck.document, fonts), slide, is_overlaid))
        });
        let Some((name, sides)) = told else { return };
        slides.set_compared_name(name.into());
        match sides {
            Ok(sides) => self.put_sides(sides),
            Err(error) => self.report(Some(Err(error))),
        }
    }

    fn put_sides(&self, Sides { before, after, compared }: Sides) {
        let slides = self.slides();
        let (changed, gone) = (compared.changed.len(), compared.changed.len() + compared.removed.len());
        let has_before = compared.before.is_some();
        slides.set_compared_known(has_before);
        slides.set_compared_old(if has_before { self.text.fill("- {0} phần tử khác", &[&gone.to_string()]) } else { self.text.t("Chưa có bản trước để so sánh") }.into());
        slides.set_compared_new(if has_before { self.text.fill("+ {0} phần tử thay đổi", &[&changed.to_string()]) } else { String::new() }.into());
        slides.set_compared_before(before);
        slides.set_compared_after(after);
    }

    pub(super) fn resize_compared(&self, size: (f32, f32)) {
        if size.0 >= 1.0 && size.1 >= 1.0 && self.slides_screen.compared.replace(size) != size {
            self.show_compared();
        }
    }
}
