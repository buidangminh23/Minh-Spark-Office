use crate::app::App;
use crate::desk::Paper;
use office_paint::{Fonts, Surface};
use office_sheet::Painter;

const WHEEL_ZOOM: f32 = 0.1;

impl App {
    pub(crate) fn paint_grid(&self) {
        let mut fonts = self.desk.fonts.borrow_mut();
        let fonts = fonts.get_or_insert_with(Fonts::new);
        let show = |picture| self.sheets().set_picture(picture);
        self.paint_onto(self.grid.size.get(), show, |canvas| {
            self.with_book(|book| {
                let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, canvas.scale * book.view.zoom());
                book.view.paint(&mut Painter { document: &book.document, fonts, surface: &mut surface });
            });
        });
    }

    pub(super) fn resize_grid(&self, width: f32, height: f32) {
        self.grid.size.set((width, height));
        for tab in self.desk.tabs.borrow_mut().iter_mut() {
            if let Paper::Sheet(book) = &mut tab.paper {
                book.view.resize(width, height);
            }
        }
        self.show_scroll();
    }

    pub(crate) fn fit_book(&self) {
        let (width, height) = self.grid.size.get();
        if width > 0.0 && height > 0.0 {
            self.with_book(|book| book.view.resize(width, height));
        }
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
