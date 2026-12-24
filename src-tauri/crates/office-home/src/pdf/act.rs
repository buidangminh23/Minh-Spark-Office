use crate::app::App;
use crate::desk::{text_field, wire, Form};
use crate::Act;
use office_pdf::Turn;
use slint::ModelRc;
use std::rc::Rc;

const ACTUAL: f32 = 100.0;

impl App {
    pub(crate) fn act_on_pdf(&self, act: Act, value: &str) -> bool {
        self.view_pages(act, value) || self.go_act(act, value) || self.pages_act(act) || self.pdf_file_act(act)
    }

    fn view_pages(&self, act: Act, value: &str) -> bool {
        let turned = |turn: fn(Turn) -> Turn| self.with_reader(|reader| reader.view.set_turn(turn(reader.view.turn())));
        let zoomed = |zoom: Option<f32>| self.with_reader(|reader| reader.view.set_zoom(zoom));
        match act {
            Act::ZoomIn => self.with_reader(|reader| reader.view.zoom_by(1.0)),
            Act::ZoomOut => self.with_reader(|reader| reader.view.zoom_by(-1.0)),
            Act::ZoomReset => zoomed(Some(ACTUAL)),
            Act::ZoomTo => zoomed(value.parse().ok()),
            Act::FitWidth => zoomed(None),
            Act::TurnLeft => turned(Turn::left),
            Act::TurnRight => turned(Turn::right),
            Act::Thumbs => {
                let pages = self.pages();
                pages.set_thumbs_shown(!pages.get_thumbs_shown());
                Some(())
            }
            _ => return false,
        };
        self.show_reader();
        true
    }

    fn go_act(&self, act: Act, value: &str) -> bool {
        let Some((current, count)) = self.with_reader(|reader| (reader.view.current(), reader.view.pages())) else { return false };
        let page = match act {
            Act::FirstPage => 0,
            Act::PreviousPage => current.saturating_sub(1),
            Act::NextPage => (current + 1).min(count - 1),
            Act::LastPage => count - 1,
            Act::GoToPage => match value.parse::<usize>() {
                Ok(page) => page.saturating_sub(1).min(count - 1),
                Err(_) => {
                    self.ask_page(count);
                    return true;
                }
            },
            _ => return false,
        };
        self.go_to_page(page);
        true
    }

    pub(super) fn go_to_page(&self, page: usize) {
        self.with_reader(|reader| reader.view.go_to(page));
        self.show_reader();
    }

    fn ask_page(&self, count: usize) {
        self.ask_form(Form {
            title: "Đến trang".into(),
            text: String::new(),
            agree: "Đi",
            fields: vec![text_field("", &self.pages().get_page().to_string())],
            submit: Box::new(move |app, fields| match fields[0].value.trim().parse::<usize>() {
                Ok(page) if (1..=count).contains(&page) => Ok(Box::new(move |app| app.go_to_page(page - 1))),
                _ => Err(app.text.fill("Nhập số trang từ 1 đến {0}", &[&count.to_string()])),
            }),
        });
    }
}

pub(crate) fn connect(app: &Rc<App>) {
    let pages = app.pages();
    pages.set_thumbs(ModelRc::from(app.reader.thumbs.clone()));
    let run = wire(app, |app, (across, down, zooming)| app.scroll_reader(across, down, zooming));
    pages.on_wheel(move |across, down, zooming| run((across, down, zooming)));
    let run = wire(app, |app, (across, down)| app.drag_scroller(across, down));
    pages.on_scroll_to(move |across, down| run((across, down)));
    let run = wire(app, |app, (width, height)| app.resize_reader(width, height));
    pages.on_resized(move |width, height| run((width, height)));
    let run = wire(app, |app, seen| {
        app.reader.seen.set(seen);
        app.paint_soon();
    });
    pages.on_thumbs_seen(move |top, height| run((top, height)));
    let weak = Rc::downgrade(app);
    pages.on_key(move |text, control, shift, alt| weak.upgrade().is_some_and(|app| app.reader_key(&text, control, shift, alt)));
}
