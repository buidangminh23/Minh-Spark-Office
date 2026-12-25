use super::deck_tools::read_slides;
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::PopupRow;
use office_slide::CustomShow;

fn listed(slides: &[usize]) -> String {
    slides.iter().map(|slide| (slide + 1).to_string()).collect::<Vec<_>>().join(", ")
}

impl App {
    pub(super) fn custom_show_tool(&self, name: &str, given: &str) -> bool {
        match name {
            "show-add" => self.ask_custom_show(None),
            "show-edit" => self.ask_custom_show(self.custom_show(given)),
            "show-remove" => self.change_deck(|deck, _| deck.document.remove_custom_show(given)),
            "show-play" => {
                if let Some(show) = self.custom_show(given) {
                    self.play_custom(&show.slides);
                }
            }
            _ => return false,
        }
        true
    }

    fn play_custom(&self, slides: &[usize]) {
        if let Some(plan) = self.with_deck(|deck| deck.document.show_plan(Some(slides), None)) {
            self.start_show(plan);
        }
    }

    pub(super) fn custom_shows(&self) -> Vec<CustomShow> {
        self.with_deck(|deck| deck.document.custom_shows()).unwrap_or_default()
    }

    fn custom_show(&self, id: &str) -> Option<CustomShow> {
        self.custom_shows().into_iter().find(|show| show.id == id)
    }

    pub(super) fn custom_show_rows(&self) -> Vec<PopupRow> {
        let shows = self.custom_shows();
        let add = self.lines(&[Line::Rule, tool("Thêm…", "show-add")]);
        if shows.is_empty() {
            return [vec![heading(self.text.t("Chưa có bài chiếu tùy biến."))], add].concat();
        }
        let named = |label: &str, value: &str| shows.iter().map(|show| tool_row(&self.text.fill(label, &[&show.name, &show.slides.len().to_string()]), &format!("{value}:{}", show.id), false)).collect::<Vec<_>>();
        [vec![heading(self.text.t("Danh sách bài chiếu:"))], named("{0} ({1} trang)", "show-play"), vec![heading(self.text.t("Sửa"))], named("Sửa \"{0}\"…", "show-edit"), named("Xóa \"{0}\"", "show-remove"), add].concat()
    }

    fn ask_custom_show(&self, now: Option<CustomShow>) {
        let count = self.with_deck(|deck| deck.document.slide_count()).unwrap_or(1);
        let (name, slides) = now.as_ref().map(|show| (show.name.clone(), listed(&show.slides))).unwrap_or_else(|| (self.text.fill("Bài chiếu tùy biến #{0}", &[&(self.custom_shows().len() + 1).to_string()]), format!("1-{count}")));
        let id = now.map(|show| show.id);
        self.ask_form(Form {
            title: "Bài chiếu tuỳ biến".into(),
            text: String::new(),
            agree: "Lưu",
            fields: vec![text_field("Tên bài trình chiếu tùy biến:", &name), text_field("Các trang chiếu, ví dụ 1-3, 5", &slides)],
            submit: Box::new(move |app, fields| {
                let name = fields[0].value.trim().to_owned();
                let Some(slides) = read_slides(&fields[1].value, count).filter(|_| !name.is_empty()) else { return Err(app.text.fill("Nhập tên và các số trang từ 1 đến {0}, ví dụ 1-3, 5.", &[&count.to_string()])) };
                let id = id.clone();
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.save_custom_show(id.as_deref(), &name, &slides))))
            }),
        });
    }
}
