use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{Popup, PopupRow};
use office_slide::{ShowKind, ShowSettings};

const PENS: [(&str, &str); 5] = [("#EF4444", "Đỏ"), ("#2563EB", "Xanh dương"), ("#16A34A", "Xanh lá"), ("#0F172A", "Đen"), ("#FACC15", "Vàng")];
const LASERS: [(&str, &str); 3] = [("#FF0033", "Đỏ"), ("#16C60C", "Xanh lá"), ("#0078D4", "Xanh dương")];
const MINUTE: f64 = 60.0;

impl App {
    fn change_setup(&self, change: impl FnOnce(&mut ShowSettings)) {
        self.change_deck(|deck, _| {
            let mut settings = deck.document.show_settings();
            change(&mut settings);
            deck.document.set_show_settings(&settings)
        });
    }

    fn turn_guide(&self, name: &str) {
        let shown = if name == "grid" { &self.slides_screen.grid } else { &self.slides_screen.ruler };
        shown.set(!shown.get());
        self.paint_soon();
    }

    pub(super) fn setup_tool(&self, name: &str, given: &str) -> bool {
        let given = given.to_owned();
        match name {
            "presenter" => {
                self.present_as(self.with_deck(|deck| deck.view.slide()), |plan| (plan.presenter, plan.is_kiosk, plan.is_windowed) = (true, false, false));
            }
            "rehearse" => {
                self.present_as(None, |plan| (plan.rehearses, plan.uses_timings, plan.is_kiosk, plan.loops) = (true, false, false, false));
            }
            "setup-kind" => self.change_setup(|setup| setup.kind = given.parse::<usize>().ok().and_then(|index| ShowKind::ALL.get(index)).map_or(ShowKind::Speaker, |(kind, _)| *kind)),
            "setup-all" => self.change_setup(|setup| (setup.custom, setup.range) = (None, (None, None))),
            "setup-range" => self.ask_range(),
            "setup-show" => self.change_setup(|setup| setup.custom = Some(given)),
            "setup-loops" => self.change_setup(|setup| setup.loops = !setup.loops),
            "setup-still" => self.change_setup(|setup| setup.without_effects = !setup.without_effects),
            "setup-timings" => self.change_setup(|setup| setup.uses_timings = !setup.uses_timings),
            "setup-presenter" => self.change_setup(|setup| setup.presenter = !setup.presenter),
            "setup-pen" => self.change_setup(|setup| setup.pen = given),
            "setup-laser" => self.change_setup(|setup| setup.laser = given),
            "setup-forget" => self.change_deck(|deck, _| deck.document.clear_timings()),
            "reset-slide" => {
                self.restyle_deck(|deck, slide| deck.document.reset_slide(slide));
                self.tell("Đã đặt lại vị trí, kích cỡ và định dạng của các ô chữ theo bố cục");
            }
            "guide" => self.turn_guide(&given),
            _ => return false,
        }
        true
    }

    pub(super) fn setup_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let Some(now) = self.with_deck(|deck| deck.document.show_settings()).filter(|_| popup == Popup::SlideSetup) else { return Vec::new() };
        let title = |text: &str| vec![heading(self.text.t(text))];
        let turn = |label: &str, value: &str, on: bool| tool_row(&self.text.t(label), value, on);
        let kinds = ShowKind::ALL.iter().zip(0..).map(|((kind, label), index)| turn(label, &format!("setup-kind:{index}"), *kind == now.kind)).collect();
        let is_range = now.custom.is_none() && now.range != (None, None);
        let shows = self.custom_shows().iter().map(|show| tool_row(&show.name, &format!("setup-show:{}", show.id), now.custom.as_deref() == Some(&show.id))).collect();
        [
            title("Kiểu trình chiếu"),
            kinds,
            title("Trang chiếu"),
            vec![turn("Tất cả", "setup-all", now.custom.is_none() && !is_range), turn("Từ trang đến trang…", "setup-range", is_range)],
            shows,
            title("Tùy chọn trình chiếu"),
            vec![
                turn("Lặp liên tục đến khi bấm Esc", "setup-loops", now.loops),
                turn("Trình chiếu không có hoạt hình", "setup-still", now.without_effects),
                turn("Dùng thời gian, nếu có", "setup-timings", now.uses_timings),
                turn("Dùng chế độ Diễn giả", "setup-presenter", now.presenter),
            ],
            title("Màu bút"),
            self.picked_rows(&PENS, ("setup-pen", &now.pen)),
            title("Màu con trỏ laser"),
            self.picked_rows(&LASERS, ("setup-laser", &now.laser)),
            self.lines(&[Line::Rule, tool("Xóa thời gian đã lưu", "setup-forget")]),
        ]
        .concat()
    }

    fn ask_range(&self) {
        let Some((settings, count)) = self.with_deck(|deck| (deck.document.show_settings(), deck.document.slide_count())) else { return };
        let (from, to) = (settings.range.0.unwrap_or(1), settings.range.1.unwrap_or(count));
        self.ask_form(Form {
            title: "Trang chiếu".into(),
            text: String::new(),
            agree: "Lưu",
            fields: vec![text_field("Từ", &from.to_string()), text_field("đến", &to.to_string())],
            submit: Box::new(move |app, fields| {
                let page = |index: usize| fields[index].value.trim().parse::<usize>().ok().filter(|page| (1..=count).contains(page));
                let (Some(from), Some(to)) = (page(0), page(1)) else { return Err(app.text.fill("Nhập số trang từ 1 đến {0}.", &[&count.to_string()])) };
                Ok(Box::new(move |app| app.change_setup(|setup| (setup.custom, setup.range) = (None, (Some(from), Some(to))))))
            }),
        });
    }

    pub(super) fn offer_timings(&self, times: Vec<(usize, f64)>) {
        let times: Vec<(usize, f64)> = times.into_iter().map(|(slide, seconds)| (slide, seconds.round().max(1.0))).collect();
        let total: f64 = times.iter().map(|(_, seconds)| seconds).sum();
        if times.is_empty() {
            return;
        }
        self.ask_form(Form {
            title: "Lưu thời gian diễn tập?".into(),
            text: self.text.fill("Tổng thời lượng: {0} phút {1} giây. Lưu để trang chiếu tự chuyển theo thời gian này khi trình chiếu.", &[&(total / MINUTE).floor().to_string(), &(total % MINUTE).to_string()]),
            agree: "Lưu",
            fields: Vec::new(),
            submit: Box::new(move |_, _| {
                let times = times.clone();
                Ok(Box::new(move |app| {
                    app.change_deck(|deck, _| deck.document.set_timings(&times));
                    app.tell("Đã lưu thời gian diễn tập");
                }))
            }),
        });
    }
}
