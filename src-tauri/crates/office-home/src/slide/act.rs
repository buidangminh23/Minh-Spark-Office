use super::menus::{ALIGNS, LAYOUTS, ORDERS};
use super::view_tools::Cover;
use crate::app::App;
use crate::desk::wire;
use crate::Act;
use office_paint::Color;
use office_slide::{Align, ElementChange, Layout, Order, Spread, SHAPES};
use slint::ModelRc;
use std::rc::Rc;

pub(super) const IMAGE_ENDINGS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];
const FULL_SIZE: f32 = 1.0;

fn layout_of(value: &str) -> Layout {
    value.parse::<usize>().ok().and_then(|index| LAYOUTS.get(index)).map_or(Layout::TitleContent, |(layout, _)| *layout)
}

pub(crate) fn image_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

impl App {
    pub(crate) fn act_on_slides(&self, act: Act, value: &str) -> bool {
        self.export_act(act, value) || self.clip_act(act) || self.slide_act(act, value) || self.look_act(act, value) || self.add_act(act, value) || self.arrange_act(act, value) || self.format_act(act, value) || self.form_act(act) || self.tool_act(act, value)
    }

    fn slide_act(&self, act: Act, value: &str) -> bool {
        let at = value.parse::<usize>().ok().or_else(|| self.with_deck(|deck| deck.view.slide())).unwrap_or_default();
        match act {
            Act::NewSlide => self.place_slide(|deck| deck.document.add_slide(deck.view.slide(), layout_of(value))),
            Act::DuplicateSlide => self.place_slide(|deck| deck.document.duplicate_slide(at)),
            Act::DeleteSlide => self.delete_slide(at),
            Act::SlideUp => self.move_slide(at, at.saturating_sub(1)),
            Act::SlideDown => self.move_slide(at, at + 1),
            Act::HideSlide => self.change_deck(|deck, _| {
                let hidden = deck.document.is_slide_hidden(at);
                deck.document.hide_slide(at, !hidden)
            }),
            Act::PickSlide => self.pick_slide(at),
            Act::PreviousPage => self.pick_slide(at.saturating_sub(1)),
            Act::NextPage => self.pick_slide(at + 1),
            Act::FirstPage => self.pick_slide(0),
            Act::LastPage => self.pick_slide(usize::MAX),
            Act::Background => {
                if let Some(color) = Color::parse(value) {
                    self.change_deck(|deck, _| deck.document.set_background(deck.view.slide(), color));
                }
            }
            Act::BackgroundAll => self.change_deck(|deck, _| deck.document.use_background_everywhere(deck.view.slide())),
            _ => return false,
        }
        true
    }

    pub(super) fn place_slide(&self, work: impl FnOnce(&mut super::Deck) -> Result<usize, office_slide::SlideError>) {
        self.change_deck(|deck, _| {
            let place = work(deck)?;
            deck.view.show_slide(&mut deck.document, place);
            Ok(())
        });
    }

    fn delete_slide(&self, at: usize) {
        if self.with_deck(|deck| deck.document.slide_count()) == Some(1) {
            return self.tell("Bài thuyết trình cần ít nhất một trang chiếu.");
        }
        self.place_slide(|deck| deck.document.delete_slide(at));
    }

    pub(super) fn move_slide(&self, from: usize, to: usize) {
        let count = self.with_deck(|deck| deck.document.slide_count()).unwrap_or_default();
        if from != to && from < count && to < count {
            self.place_slide(|deck| deck.document.move_slide(from, to));
        }
    }

    pub(super) fn pick_slide(&self, at: usize) {
        self.with_deck(|deck| {
            let last = deck.document.slide_count().saturating_sub(1);
            deck.view.show_slide(&mut deck.document, at.min(last));
        });
        self.show_deck();
    }

    fn look_act(&self, act: Act, value: &str) -> bool {
        let slides = self.slides();
        let zoomed = |zoom: Option<f32>| self.with_deck(|deck| deck.view.set_zoom(zoom));
        let stepped = |steps: f32| {
            let (width, height) = self.slides_screen.size.get();
            self.with_deck(|deck| deck.view.zoom_by(steps, width / 2.0, height / 2.0))
        };
        match act {
            Act::ZoomIn => stepped(1.0),
            Act::ZoomOut => stepped(-1.0),
            Act::ZoomReset => zoomed(Some(FULL_SIZE)),
            Act::ZoomTo => zoomed(value.parse::<f32>().ok().map(|percent| percent / 100.0)),
            Act::FitWidth => zoomed(None),
            Act::Notes => {
                slides.set_notes_shown(!slides.get_notes_shown());
                Some(())
            }
            Act::Sorter => {
                self.end_text();
                self.slides_screen.painted.borrow_mut().clear();
                self.cover_with(if slides.get_sorting() { Cover::Nothing } else { Cover::Sorter });
                Some(())
            }
            Act::Present => return self.present(None),
            Act::PresentHere => return self.present(self.with_deck(|deck| deck.view.slide())),
            _ => return false,
        };
        self.show_deck();
        true
    }

    fn add_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::InsertText => self.change_deck(|deck, fonts| {
                let id = deck.document.add_text(deck.view.slide())?;
                deck.view.select(vec![id.clone()]);
                deck.view.begin_text(&mut deck.document, fonts, &id)?;
                deck.view.select_all_text(&deck.document, fonts)
            }),
            Act::Shape => self.change_deck(|deck, _| {
                let id = deck.document.add_shape(deck.view.slide(), value)?;
                deck.view.select(vec![id]);
                Ok(())
            }),
            Act::InsertImage => self.pick_then("PNG, JPG, WebP, GIF", &IMAGE_ENDINGS, true, |app, files| {
                for (name, bytes) in files {
                    app.add_picture(&name, &bytes);
                }
            }),
            _ => return false,
        }
        true
    }

    pub(super) fn add_picture(&self, name: &str, bytes: &[u8]) {
        let Some(kind) = image_type(bytes) else { return self.fail(&self.text.fill("\"{0}\" không phải tệp ảnh đọc được.", &[name])) };
        let source = office_slide::data_url(kind, bytes);
        self.change_deck(|deck, _| {
            let id = deck.document.add_image(deck.view.slide(), &source)?;
            deck.view.select(vec![id]);
            Ok(())
        });
    }

    fn arrange_act(&self, act: Act, value: &str) -> bool {
        let at = || value.parse::<usize>().unwrap_or_default();
        match act {
            Act::AlignObjects => self.on_picked(|deck, slide, ids| deck.document.align(slide, ids, ALIGNS.get(at()).map_or(Align::Left, |(align, _)| *align))),
            Act::Spread => self.on_picked(|deck, slide, ids| deck.document.distribute(slide, ids, if value == "down" { Spread::Vertical } else { Spread::Horizontal })),
            Act::Order => self.on_picked(|deck, slide, ids| deck.document.reorder(slide, ids, ORDERS.get(at()).map_or(Order::Front, |(order, _)| *order))),
            Act::Group => self.on_picked(|deck, slide, ids| deck.document.group(slide, ids)),
            Act::Ungroup => self.on_picked(|deck, slide, ids| deck.document.ungroup(slide, ids)),
            Act::Lock => {
                let locked = self.with_deck(|deck| deck.picked().iter().all(|element| element.is_locked())).unwrap_or_default();
                self.change_picked(&ElementChange::Locked(!locked));
            }
            Act::ShapeKind => {
                if let Some(shape) = SHAPES.iter().find(|shape| shape.id == value) {
                    self.change_picked(&ElementChange::Shape(shape.id));
                }
            }
            _ => return false,
        }
        true
    }

    pub(super) fn end_text(&self) {
        self.with_deck(|deck| deck.view.end_text(&mut deck.document));
    }

    fn note(&self, text: &str) {
        let outcome = self.with_deck(|deck| deck.document.set_notes(deck.view.slide(), text));
        self.report(outcome);
        self.show_steps();
        self.store_soon();
    }
}

pub(crate) fn connect(app: &Rc<App>) {
    let slides = app.slides();
    slides.set_thumbs(ModelRc::from(app.slides_screen.thumbs.clone()));
    let run = wire(app, |app, (step, x, y, shift)| app.slide_pointer(step, x, y, shift));
    slides.on_pointer(move |step, x, y, shift| run((step, x, y, shift)));
    let run = wire(app, |app, (x, y)| app.hover_slide(x, y));
    slides.on_hover(move |x, y| run((x, y)));
    let run = wire(app, |app, (across, down, zooming)| app.wheel_slide(across, down, zooming));
    slides.on_wheel(move |across, down, zooming| run((across, down, zooming)));
    let run = wire(app, |app, (across, down)| app.scroll_slide(across, down));
    slides.on_scroll_to(move |across, down| run((across, down)));
    let run = wire(app, |app, (width, height)| app.resize_slide(width, height));
    slides.on_resized(move |width, height| run((width, height)));
    let run = wire(app, |app, (rows, size)| app.see_thumbs(rows, size));
    slides.on_thumbs_seen(move |first, last, width, height| run(((first, last), (width, height))));
    let run = wire(app, |app, (from, to): (i32, i32)| app.move_slide(from.max(0) as usize, to.max(0) as usize));
    slides.on_reorder(move |from, to| run((from, to)));
    slides.set_outline(ModelRc::from(app.slides_screen.outline.clone()));
    slides.on_note(wire(app, |app, text: slint::SharedString| app.note(&text)));
    slides.on_typed(wire(app, |app, text: slint::SharedString| app.type_on_slide(&text)));
    slides.set_pane_rows(ModelRc::from(app.slides_screen.pane.rows.clone()));
    slides.set_pane_tools(ModelRc::from(app.slides_screen.pane.tools.clone()));
    slides.on_pane_tool(wire(app, |app, value: slint::SharedString| app.pane_tool(&value)));
    let run = wire(app, |app, (value, x, y): (slint::SharedString, f32, f32)| app.pane_pick(&value, (x, y)));
    slides.on_pane_pick(move |value, x, y| run((value, x, y)));
    let run = wire(app, |app, size| app.resize_compared(size));
    slides.on_compare_resized(move |width, height| run((width, height)));
    connect_show(app, &slides);
    let weak = Rc::downgrade(app);
    slides.on_key(move |text, control, shift, alt| weak.upgrade().is_some_and(|app| app.slide_key(&text, control, shift, alt)));
}

fn connect_show(app: &Rc<App>, slides: &crate::Slides) {
    let run = wire(app, |app, size| app.resize_show(size));
    slides.on_show_resized(move |width, height| run((width, height)));
    let run = wire(app, |app, (step, x, y)| app.show_pointer(step, (x, y)));
    slides.on_show_pointer(move |step, x, y| run((step, x, y)));
    let run = wire(app, |app, at| app.hover_show(at));
    slides.on_show_hover(move |x, y| run((x, y)));
    slides.on_show_button(wire(app, |app, value: slint::SharedString| app.show_button(&value)));
    slides.on_step_show(wire(app, App::step_show));
    let weak = Rc::downgrade(app);
    slides.on_show_key(move |text| weak.upgrade().is_some_and(|app| app.show_key(&text)));
}
