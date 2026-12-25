use super::format::{style_id, ALIGNS, LISTS, MARKS};
use super::ribbon::{PICTURE_TAB, TABLE_TAB};
use super::Writing;
use crate::app::App;
use crate::{Act, Caret, Tools};
use office_doc::{Format, Painter};
use office_paint::Surface;
use slint::{ComponentHandle, TimerMode};
use std::time::Duration;

const FULL: f32 = 100.0;
const ZOOM_STEP: f32 = 10.0;
const COUNT_WAIT: Duration = Duration::from_millis(400);

fn share(at: f64, full: f64, seen: f64) -> f32 {
    if full > seen { (at / (full - seen)) as f32 } else { 0.0 }
}

fn part_seen(full: f64, seen: f64) -> f32 {
    if seen > 0.0 && full > seen { (seen / full) as f32 } else { 1.0 }
}

fn text_tools(tools: &mut Tools, format: &Format) {
    let marked = |act: Act| MARKS.iter().any(|(own, kind)| *own == act && format.has(*kind));
    let aligned = |act: Act| ALIGNS.iter().any(|(own, align)| *own == act && format.align == Some(*align));
    let listed = |act: Act| LISTS.iter().any(|(own, list)| *own == act && format.list == Some(*list));
    tools.bold = marked(Act::Bold);
    tools.italic = marked(Act::Italic);
    tools.underline = marked(Act::Underline);
    tools.strike = marked(Act::Strike);
    tools.subscript = marked(Act::Subscript);
    tools.superscript = marked(Act::Superscript);
    tools.left = aligned(Act::Left);
    tools.center = aligned(Act::Center);
    tools.right = aligned(Act::Right);
    tools.justify = aligned(Act::Justify);
    tools.bullets = listed(Act::Bullets);
    tools.numbers = listed(Act::Numbers);
    tools.checklist = listed(Act::Checklist);
    tools.quote = format.quoted;
    tools.spacing = format.line_height.map(|lines| lines.to_string()).unwrap_or_default().into();
}

impl App {
    pub(crate) fn fit_writing(&self) {
        let (width, height) = self.doc_screen.size.get();
        let scale = self.home.window().scale_factor();
        if width <= 0.0 || height <= 0.0 {
            return;
        }
        self.with_writing(|writing| {
            writing.view.resize(width, height);
            writing.view.set_device_scale(scale);
            if writing.fitted {
                let zoom = writing.view.page_width_zoom();
                writing.view.set_zoom(zoom);
            }
        });
    }

    pub(super) fn resize_doc(&self, width: f32, height: f32) {
        self.doc_screen.size.set((width, height));
        self.fit_writing();
        self.show_writing();
    }

    pub(crate) fn show_writing(&self) {
        let name = self.with_tab(|tab| tab.meta.name.clone()).unwrap_or_default();
        let shown = self.with_page(|writing, fonts| {
            writing.view.set_title(&name);
            writing.show_merge();
            writing.view.refresh(&writing.document, fonts);
            let mut tools = Tools { fitted: writing.fitted, actual: !writing.fitted && writing.view.zoom() == 1.0, signs: writing.view.shows_signs(), ..Tools::default() };
            let format = writing.document.format();
            let style = format.as_ref().map(style_id).unwrap_or_default();
            if let Some(format) = &format {
                text_tools(&mut tools, format);
                let (family, size) = writing.view.font_of(format);
                tools.font = family.split(',').next().unwrap_or_default().trim_matches(['\'', '"', ' ']).into();
                tools.size = ((size * 10.0).round() / 10.0).to_string().into();
            }
            (tools, style, if writing.document.picked_picture().is_some() { Some(PICTURE_TAB) } else { format.is_some_and(|format| format.in_table).then_some(TABLE_TAB) }, writing.view.zoom())
        });
        let Some((mut tools, style, context, zoom)) = shown else { return };
        tools.block_style = self.shown_style(&style).into();
        tools.painter = self.is_brushing();
        (tools.marker, tools.eraser) = (self.doc_screen.inking.is_marking(), self.doc_screen.inking.is_rubbing());
        self.editor().set_zoom((zoom * FULL).round() as i32);
        self.editor().set_tools(tools);
        self.put_context(context);
        self.show_doc_pane();
        self.show_doc_place();
        self.show_doc_tools();
        self.show_quick();
        self.count_words_soon();
    }

    pub(super) fn show_doc_place(&self) {
        let docs = self.docs();
        let Some((at, full, seen, page, pages, caret)) = self.with_page(|writing, fonts| {
            let zoom = writing.view.zoom();
            let caret = writing.view.caret(&writing.document, fonts).map(|place| Caret { x: place.x * zoom, y: place.y * zoom, size: place.height * zoom });
            let view = &writing.view;
            (view.scrolled(), view.extent(), view.visible(), view.current_page() + 1, view.page_count(), caret.map(|caret| (caret, writing.document.selection().is_empty())))
        }) else {
            return;
        };
        docs.set_page_x(part_seen(full.0, seen.0));
        docs.set_page_y(part_seen(full.1, seen.1));
        docs.set_scroll_x(share(at.0, full.0, seen.0));
        docs.set_scroll_y(share(at.1, full.1, seen.1));
        docs.set_page(page as i32);
        docs.set_pages(pages as i32);
        docs.set_caret_shown(caret.as_ref().is_some_and(|(_, alone)| *alone));
        if let Some((caret, _)) = caret {
            docs.set_caret(caret);
        }
        self.show_ruler();
        docs.set_caret_turn(docs.get_caret_turn().wrapping_add(1));
        self.paint_soon();
    }

    fn count_words_soon(&self) {
        self.doc_screen.counting.start(TimerMode::SingleShot, COUNT_WAIT, || Self::with_current(Self::show_words));
    }

    fn show_words(&self) {
        if let Some(counts) = self.with_writing(|writing| writing.document.counts()) {
            self.docs().set_words(self.text.fill("{0} từ · {1} ký tự", &[&counts.words.to_string(), &counts.characters.to_string()]).into());
        }
    }

    pub(super) fn wheel_doc(&self, across: f32, down: f32, zooming: bool) {
        if zooming {
            return self.step_zoom(down > 0.0);
        }
        self.with_writing(|writing| {
            let zoom = writing.view.zoom();
            writing.view.wheel(f64::from(-across / zoom), f64::from(-down / zoom));
        });
        self.show_doc_place();
    }

    pub(super) fn scroll_doc(&self, across: f32, down: f32) {
        self.with_writing(|writing| {
            let (at, full, seen) = (writing.view.scrolled(), writing.view.extent(), writing.view.visible());
            let along = |share: f32, at: f64, full: f64, seen: f64| if share < 0.0 { at } else { f64::from(share) * (full - seen).max(0.0) };
            writing.view.set_scroll(along(across, at.0, full.0, seen.0), along(down, at.1, full.1, seen.1));
        });
        self.show_doc_place();
    }

    fn step_zoom(&self, up: bool) {
        let percent = self.with_writing(|writing| writing.view.zoom() * FULL).unwrap_or(FULL);
        let step = if up { (percent / ZOOM_STEP + 0.01).floor() + 1.0 } else { (percent / ZOOM_STEP - 0.01).ceil() - 1.0 };
        self.zoom_doc(step * ZOOM_STEP / FULL);
    }

    fn zoom_doc(&self, zoom: f32) {
        self.look_at_doc(|writing: &mut Writing, _| {
            writing.fitted = false;
            writing.view.set_zoom(zoom);
        });
    }

    pub(super) fn doc_zoom_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::ZoomIn | Act::ZoomOut => self.step_zoom(act == Act::ZoomIn),
            Act::ZoomReset => self.zoom_doc(1.0),
            Act::ZoomTo => self.zoom_doc(value.parse::<f32>().map_or(1.0, |percent| percent / FULL)),
            Act::FitWidth => {
                self.with_writing(|writing| writing.fitted = true);
                self.fit_writing();
                self.show_writing();
            }
            _ => return false,
        }
        true
    }

    pub(crate) fn paint_writing(&self) {
        let show = |picture| self.docs().set_picture(picture);
        self.paint_onto(self.doc_screen.size.get(), show, |canvas| {
            self.with_page(|writing, fonts| {
                let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, writing.view.scale());
                writing.view.paint(&mut Painter { document: &writing.document, fonts, surface: &mut surface, caret: false });
            });
        });
    }
}
