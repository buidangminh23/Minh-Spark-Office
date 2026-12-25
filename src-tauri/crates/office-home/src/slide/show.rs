use super::menus::{short, SIZES};
use super::Deck;
use crate::app::App;
use crate::desk::menus::choice;
use crate::{Act, Caret, PopupRow, Tools};
use office_paint::Surface;
use office_slide::{style_of, vertical_align, Bullet, CellLook, Element, Kind, Painter, TextAlign, TextLook, VerticalAlign};
use slint::ComponentHandle;
use std::time::Duration;

const FULL: f32 = 100.0;
const ZOOMS: [&str; 6] = ["50", "75", "100", "125", "150", "200"];
const THUMB_WAIT: Duration = Duration::from_millis(180);

fn share(at: f32, full: f32, seen: f32) -> f32 {
    if full > seen { at / (full - seen) } else { 0.0 }
}

fn part_seen(full: f32, seen: f32) -> f32 {
    if seen > 0.0 && full > seen { seen / full } else { 1.0 }
}

fn text_tools(tools: &mut Tools, element: &Element, look: &TextLook) {
    let (style, align) = (&look.style, look.align);
    let (vertical, bullet) = (vertical_align(element), element.bullet());
    tools.superscript = look.raise > 0.0;
    tools.subscript = look.raise < 0.0;
    tools.bold = style.bold;
    tools.italic = style.italic;
    tools.underline = style.underline;
    tools.strike = style.strike;
    tools.font = style.family.split(',').next().unwrap_or_default().trim_matches(['\'', '"', ' ']).into();
    tools.size = short(f64::from(style.size)).into();
    tools.spacing = look.line_height.map(short).unwrap_or_default().into();
    tools.left = align == TextAlign::Left;
    tools.center = align == TextAlign::Center;
    tools.right = align == TextAlign::Right;
    tools.justify = align == TextAlign::Justify;
    tools.top = vertical == VerticalAlign::Top;
    tools.middle = vertical == VerticalAlign::Middle;
    tools.bottom = vertical == VerticalAlign::Bottom;
    tools.numbers = bullet == Some(Bullet::Number);
    tools.bullets = bullet.is_some() && !tools.numbers;
}

fn cell_tools(tools: &mut Tools, look: &CellLook) {
    tools.bold = look.bold;
    tools.size = short(look.size).into();
    tools.font = look.font.split(',').next().unwrap_or_default().trim_matches(['\'', '"', ' ']).into();
    tools.left = look.align == TextAlign::Left;
    tools.center = look.align == TextAlign::Center;
    tools.right = look.align == TextAlign::Right;
    tools.top = look.vertical == VerticalAlign::Top;
    tools.middle = look.vertical == VerticalAlign::Middle;
    tools.bottom = look.vertical == VerticalAlign::Bottom;
}

fn context_of(deck: &Deck) -> Option<usize> {
    let first = deck.picked().into_iter().next()?;
    match first.kind {
        Kind::Shape => Some(0),
        Kind::Image => Some(1),
        Kind::Table => Some(2),
        Kind::Text => None,
        Kind::Other => Some(match first.fields.text("type").as_deref() {
            Some("chart") => 3,
            Some("smartart") => 4,
            _ => 5,
        }),
    }
}

impl App {
    pub(crate) fn fit_deck(&self) {
        let (width, height) = self.slides_screen.size.get();
        let scale = self.home.window().scale_factor();
        if width > 0.0 && height > 0.0 {
            self.with_deck(|deck| deck.view.resize(width, height, scale));
        }
    }

    pub(super) fn resize_slide(&self, width: f32, height: f32) {
        self.slides_screen.size.set((width, height));
        self.fit_deck();
        self.show_deck();
    }

    pub(crate) fn show_deck(&self) {
        self.slides_screen.preview.take();
        let slides = self.slides();
        let Some((slide, count, hidden, notes, theme, ratio)) = self.with_deck(|deck| {
            let slide = deck.view.slide();
            let notes = deck.document.notes(slide).unwrap_or_default();
            (slide, deck.document.slide_count(), deck.document.is_slide_hidden(slide), notes, deck.document.theme_name(), deck.document.aspect().width() / office_slide::SLIDE_HEIGHT)
        }) else {
            return;
        };
        slides.set_slide(slide as i32 + 1);
        slides.set_count(count as i32);
        slides.set_theme(theme.into());
        slides.set_ratio(ratio);
        if slides.get_notes() != notes.as_str() {
            slides.set_notes(notes.into());
        }
        self.show_slide_tools(hidden);
        self.put_context(self.with_deck(|deck| context_of(deck)).flatten());
        self.show_slide_place();
        self.show_slides();
        self.show_pane();
        self.show_compared();
        self.show_views();
        self.thumbs_soon(THUMB_WAIT);
    }

    fn show_slide_tools(&self, hidden: bool) {
        let slides = self.slides();
        let Some((zoom, fitted, picked)) = self.with_deck(|deck| (deck.view.zoom() * FULL, deck.view.is_fitted(), deck.picked())) else { return };
        let mut tools = Tools { fitted, actual: !fitted && zoom.round() == FULL, hidden, notes: slides.get_notes_shown(), sorter: slides.get_sorting(), ..Tools::default() };
        if let Some(first) = picked.first() {
            tools.locked = picked.iter().all(|element| element.is_locked());
            tools.shadow = first.has_shadow();
            tools.painter = self.slides_screen.brush.borrow().is_some();
            if let Some(look) = self.with_deck(|deck| deck.view.cell_look(&deck.document)).flatten() {
                cell_tools(&mut tools, &look);
            }
            if let Some(element) = picked.iter().find(|element| element.holds_text()) {
                if let Some(look) = self.with_deck(|deck| deck.view.text_look(element)) {
                    text_tools(&mut tools, element, &look);
                }
            }
        }
        slides.set_picked(picked.len() as i32);
        self.editor().set_zoom(zoom.round() as i32);
        self.editor().set_tools(tools);
    }

    pub(super) fn show_slide_place(&self) {
        let slides = self.slides();
        let Some((at, full)) = self.with_deck(|deck| (deck.view.scroll(), deck.view.full_size())) else { return };
        let seen = self.slides_screen.size.get();
        slides.set_page_x(part_seen(full.0, seen.0));
        slides.set_page_y(part_seen(full.1, seen.1));
        slides.set_scroll_x(share(at.0, full.0, seen.0));
        slides.set_scroll_y(share(at.1, full.1, seen.1));
        let caret = self.with_type(|deck, fonts| {
            let zoom = deck.view.zoom();
            let style = deck.picked().first().map(|element| style_of(element));
            let place = deck.view.caret(&deck.document, fonts).ok().flatten()?;
            Some(Caret { x: place.x, y: place.y, size: style.map_or(place.height, |style| style.size * zoom) })
        });
        if let Some(Some(caret)) = caret {
            slides.set_caret(caret);
        }
        self.paint_soon();
    }

    pub(super) fn wheel_slide(&self, across: f32, down: f32, zooming: bool) {
        let (x, y) = self.slides_screen.pointer.get();
        if !zooming && self.with_deck(|deck| deck.view.is_fitted()).unwrap_or_default() {
            return;
        }
        self.with_deck(|deck| if zooming { deck.view.zoom_by(down.signum(), x, y) } else { deck.view.scroll_by(-across, -down) });
        if zooming { self.show_deck() } else { self.show_slide_place() }
    }

    pub(super) fn scroll_slide(&self, across: f32, down: f32) {
        let seen = self.slides_screen.size.get();
        self.with_deck(|deck| {
            let (at, full) = (deck.view.scroll(), deck.view.full_size());
            let along = |share: f32, at: f32, full: f32, seen: f32| if share < 0.0 { at } else { share * (full - seen).max(0.0) };
            deck.view.scroll_to(along(across, at.0, full.0, seen.0), along(down, at.1, full.1, seen.1));
        });
        self.show_slide_place();
    }

    pub(crate) fn paint_slides(&self) {
        if self.is_showing() {
            return self.paint_show();
        }
        if self.slides().get_sorting() || self.slides().get_comparing() || self.slides().get_paging() {
            return;
        }
        let show = |picture| self.slides().set_picture(picture);
        self.paint_onto(self.slides_screen.size.get(), show, |canvas| {
            let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, canvas.scale);
            let mut pictures = self.slides_screen.pictures.borrow_mut();
            let guides = (self.slides_screen.grid.get(), self.slides_screen.ruler.get());
            let outcome = self.with_type(|deck, fonts| {
                let mut painter = Painter { document: &deck.document, fonts, pictures: &mut pictures, surface: &mut surface };
                deck.view.paint(&mut painter)?;
                self.paint_preview(&mut painter, deck.view.slide_rect())?;
                deck.view.paint_aids(&mut painter, guides);
                self.paint_pen(&mut painter, &deck.view);
                Ok::<_, office_slide::SlideError>(())
            });
            if let Some(Err(error)) = outcome {
                eprintln!("slide: {error}");
            }
        });
    }

    pub(super) fn slide_zooms(&self) -> Vec<PopupRow> {
        let tools = self.editor().get_tools();
        let zoom = self.editor().get_zoom().to_string();
        let fixed = ZOOMS.iter().map(|value| choice(&format!("{value}%"), Act::ZoomTo, value, !tools.fitted && zoom == *value));
        std::iter::once(choice(&self.text.t("Vừa khung"), Act::ZoomTo, "", tools.fitted)).chain(fixed).collect()
    }

    pub(super) fn size_rows(&self) -> Vec<PopupRow> {
        let size = self.editor().get_tools().size;
        SIZES.iter().map(|value| choice(value, Act::Size, value, size == *value)).collect()
    }

    pub(super) fn line_width_rows(&self, act: Act, values: &[&str], unit: &str, now: Option<f64>) -> Vec<PopupRow> {
        values.iter().map(|value| choice(&format!("{value}{unit}"), act, value, now.is_some_and(|now| short(now) == *value))).collect()
    }

    pub(super) fn show_steps(&self) {
        if let Some((undo, redo)) = self.with_deck(|deck| (deck.document.can_undo(), deck.document.can_redo())) {
            self.editor().set_can_undo(undo);
            self.editor().set_can_redo(redo);
        }
        self.show_state();
    }
}
