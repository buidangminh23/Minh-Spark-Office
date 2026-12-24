use crate::app::App;
use office_paint::{Fonts, Surface};
use office_sheet::Painter;
use slint::{ComponentHandle, Image, SharedPixelBuffer, TimerMode};
use std::time::Duration;

const WHEEL_ZOOM: f32 = 0.1;
const LARGEST_SIDE: u32 = 16_384;

impl App {
    pub(crate) fn paint_soon(&self) {
        if !self.desk.painting.running() {
            self.desk.painting.start(TimerMode::SingleShot, Duration::ZERO, || Self::with_current(Self::paint_grid));
        }
    }

    pub(crate) fn paint_grid(&self) {
        let window = self.home.window().scale_factor();
        let (width, height) = self.desk.size.get();
        let (across, down) = ((width * window).round() as u32, (height * window).round() as u32);
        if !(1..=LARGEST_SIDE).contains(&across) || !(1..=LARGEST_SIDE).contains(&down) {
            return;
        }
        let sheets = self.sheets();
        sheets.set_picture(Image::default());
        let mut pixels = self.desk.pixels.borrow_mut();
        if (pixels.width(), pixels.height()) != (across, down) {
            *pixels = SharedPixelBuffer::new(across, down);
        }
        let mut fonts = self.desk.fonts.borrow_mut();
        let fonts = fonts.get_or_insert_with(Fonts::new);
        self.with_book(|book| {
            let mut surface = Surface::new(pixels.make_mut_bytes(), across, down, window * book.view.zoom());
            book.view.paint(&mut Painter { document: &book.document, fonts, surface: &mut surface });
        });
        sheets.set_picture(Image::from_rgba8(pixels.clone()));
    }

    pub(crate) fn resize_grid(&self, width: f32, height: f32) {
        self.desk.size.set((width, height));
        for book in self.desk.books.borrow_mut().iter_mut() {
            book.view.resize(width, height);
        }
        self.show_scroll();
    }

    pub(crate) fn wheel(&self, x: f32, y: f32, zooming: bool) {
        if zooming {
            let zoom = self.with_book(|book| book.view.zoom()).unwrap_or(1.0);
            return self.set_zoom(zoom + WHEEL_ZOOM * y.signum());
        }
        self.with_book(|book| book.view.scroll_by(f64::from(-x), f64::from(-y)));
        self.show_scroll();
    }

    pub(crate) fn scroll_to(&self, x: f32, y: f32) {
        self.with_book(|book| {
            let ((width, height), (across, down), at) = (book.view.extent(), book.view.visible(), book.view.scrolled());
            let along = |share: f32, extent: f64, visible: f64, at: f64| if share < 0.0 { at } else { f64::from(share) * (extent - visible).max(0.0) };
            book.view.set_scroll(along(x, width, across, at.0), along(y, height, down, at.1));
        });
        self.show_scroll();
    }

    pub(crate) fn set_zoom(&self, zoom: f32) {
        self.with_book(|book| book.view.set_zoom((zoom * 100.0).round() / 100.0));
        self.show_place();
    }
}
