use crate::app::App;
use crate::desk::sync;
use crate::{Act, PageThumb, PopupRow, Tools};
use slint::{Image, Model};

const ACTUAL: f32 = 100.0;
const THUMB_STEP: f32 = 150.0;
const ZOOMS: [&str; 6] = ["50", "75", "100", "125", "150", "200"];

fn share(at: f32, full: f32, seen: f32) -> f32 {
    if full > seen { at / (full - seen) } else { 0.0 }
}

fn part_seen(full: f32, seen: f32) -> f32 {
    if seen > 0.0 && full > seen { seen / full } else { 1.0 }
}

impl App {
    pub(crate) fn fit_reader(&self) {
        let (width, height) = self.reader.size.get();
        if width > 0.0 && height > 0.0 {
            self.with_reader(|reader| reader.view.resize(width, height));
        }
    }

    pub(crate) fn show_reader(&self) {
        let shown = self.with_reader(|reader| (reader.view.current(), reader.view.pages(), reader.view.zoom(), reader.view.is_fitted(), reader.round));
        let Some((current, count, zoom, fitted, round)) = shown else { return };
        self.show_thumbs(current, count, round);
        let pages = self.pages();
        pages.set_page(current as i32 + 1);
        pages.set_pages(count as i32);
        let editor = self.editor();
        let zoom = zoom.round();
        editor.set_zoom(zoom as i32);
        editor.set_tools(Tools { fitted, actual: !fitted && zoom == ACTUAL, thumbs: pages.get_thumbs_shown(), ..Tools::default() });
        self.show_scrollers();
        self.paint_soon();
    }

    fn show_scrollers(&self) {
        let Some((at, full, seen)) = self.with_reader(|reader| (reader.view.offset(), reader.view.full_size(), reader.view.size())) else { return };
        let pages = self.pages();
        pages.set_page_x(part_seen(full.0, seen.0));
        pages.set_page_y(part_seen(full.1, seen.1));
        pages.set_scroll_x(share(at.0, full.0, seen.0));
        pages.set_scroll_y(share(at.1, full.1, seen.1));
    }

    fn show_thumbs(&self, current: usize, count: usize, round: u64) {
        let thumbs = &self.reader.thumbs;
        if self.reader.round.replace(Some(round)) != Some(round) || thumbs.row_count() != count {
            thumbs.set_vec((0..count).map(|page| PageThumb { number: page as i32 + 1, active: page == current, picture: Image::default() }).collect::<Vec<_>>());
            self.with_reader(|reader| reader.thumbed.clear());
        } else {
            sync(thumbs, thumbs.iter().map(|thumb| PageThumb { active: thumb.number == current as i32 + 1, ..thumb }).collect());
        }
        let ((top, height), at) = (self.reader.seen.get(), current as f32 * THUMB_STEP);
        if height > 0.0 && (at < top || at + THUMB_STEP > top + height) {
            self.pages().set_thumbs_y(if at < top { at } else { at + THUMB_STEP - height });
        }
    }

    pub(super) fn resize_reader(&self, width: f32, height: f32) {
        self.reader.size.set((width, height));
        self.fit_reader();
        self.show_reader();
    }

    pub(super) fn scroll_reader(&self, across: f32, down: f32, zooming: bool) {
        self.with_reader(|reader| if zooming { reader.view.zoom_by(down.signum()) } else { reader.view.scroll_by(-across, -down) });
        self.show_reader();
    }

    pub(super) fn drag_scroller(&self, across: f32, down: f32) {
        self.with_reader(|reader| {
            let (at, full, seen) = (reader.view.offset(), reader.view.full_size(), reader.view.size());
            let along = |share: f32, at: f32, full: f32, seen: f32| if share < 0.0 { at } else { share * (full - seen).max(0.0) };
            reader.view.scroll_to(along(across, at.0, full.0, seen.0), along(down, at.1, full.1, seen.1));
        });
        self.show_reader();
    }

    pub(crate) fn zoom_rows(&self) -> Vec<PopupRow> {
        let tools = self.editor().get_tools();
        let zoom = self.editor().get_zoom().to_string();
        let row = |label: String, value: &str, on: bool| PopupRow { label: label.into(), act: Act::ZoomTo, value: value.into(), on, ..PopupRow::default() };
        let fixed = ZOOMS.iter().map(|value| row(format!("{value}%"), value, !tools.fitted && zoom == *value));
        std::iter::once(row(self.text.t("Vừa khung"), "", tools.fitted)).chain(fixed).collect()
    }
}
