use super::forms::typed;
use super::pane::{Shown, Side};
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{PaneRow, Popup, PopupRow};
use office_paint::Color;
use office_slide::{animation, AnimationRow, Category, ElementId, Timing, AFTER_CHOICES, ANIMATIONS, ANIMATION_WAYS, REPEATS, STARTS, TEXT_MODES};

const NEEDS_OBJECT: &str = "Vui lòng chọn một đối tượng trên trang chiếu trước khi gán hoạt hình";
const FREE_PATH: &str = "path-custom";
const SECONDS: std::ops::RangeInclusive<f64> = 0.1..=60.0;
const DELAYS: std::ops::RangeInclusive<f64> = 0.0..=60.0;
const DIM: &str = "dim";

struct Timed {
    place: usize,
    slide: usize,
    row: AnimationRow,
    timing: Timing,
}

impl App {
    fn effects(&self) -> Vec<AnimationRow> {
        self.with_deck(|deck| deck.document.animation_rows(deck.view.slide())).unwrap_or_default()
    }

    fn timed(&self) -> Option<Timed> {
        let picked = self.with_deck(|deck| deck.picked_ids())?;
        let is_open = self.slides_screen.pane.side.get() == Side::Effects;
        let wanted = self.slides_screen.pane.picked.borrow().parse::<usize>().ok().filter(|_| is_open);
        let rows = self.effects();
        let place = wanted.filter(|place| rows.get(*place).is_some_and(|row| picked.is_empty() || picked.contains(&row.element))).or_else(|| rows.iter().position(|row| picked.contains(&row.element)))?;
        let row = rows.into_iter().nth(place)?;
        let (slide, timing) = self.with_deck(|deck| (deck.view.slide(), deck.document.timing(deck.view.slide(), &row.element, &row.id)))?;
        Some(Timed { place, slide, row, timing: timing? })
    }

    fn retime(&self, change: impl FnOnce(&mut Timing)) {
        let Some(Timed { slide, row, mut timing, .. }) = self.timed() else { return };
        change(&mut timing);
        self.change_deck(|deck, _| deck.document.set_animation(slide, &row.element, (&row.id, &timing)));
        self.play_effects(&[row.element]);
    }

    pub(super) fn timing_tool(&self, name: &str, given: &str) -> bool {
        let given = given.to_owned();
        match name {
            "effect-pane" => self.toggle_pane(Side::Effects),
            "effect-add" => self.add_effect(&given),
            "effect-clear" => self.clear_effects(),
            "effect-play" => {
                if !self.play_effects(&[]) {
                    self.tell("Trang chiếu này chưa có hoạt ảnh nào.");
                }
            }
            "effect-earlier" | "effect-later" => self.shift_effect(name == "effect-earlier"),
            "effect-remove" => self.remove_effect(),
            "effect-start" => self.retime(|timing| timing.start = given),
            "effect-way" => self.retime(|timing| timing.way = given),
            "effect-letters" => self.retime(|timing| timing.letters = given),
            "effect-after" if given == DIM => self.ask_dim(),
            "effect-after" => self.retime(|timing| timing.after = given),
            "effect-repeat" => self.retime(|timing| timing.repeat = given),
            "effect-trigger" => self.retime(|timing| timing.trigger = Some(given).filter(|id| !id.is_empty())),
            "effect-is" => self.retime(|timing| match given.as_str() {
                "smooth-start" => timing.smooth.0 = !timing.smooth.0,
                "smooth-end" => timing.smooth.1 = !timing.smooth.1,
                "bounces" => timing.bounces = !timing.bounces,
                _ => timing.reverses = !timing.reverses,
            }),
            "effect-time" => self.ask_timing(),
            _ => return false,
        }
        true
    }

    fn add_effect(&self, kind: &str) {
        let ids = self.with_deck(|deck| deck.picked_ids()).unwrap_or_default();
        let Some(known) = animation(kind).filter(|_| !ids.is_empty()) else { return self.tell(NEEDS_OBJECT) };
        self.end_text();
        self.change_deck(|deck, _| deck.document.add_animation(deck.view.slide(), &ids, kind));
        self.play_effects(&ids);
        self.tell(&self.text.fill("Đã gán hoạt hình \"{0}\"", &[&self.text.t(known.label)]));
    }

    fn clear_effects(&self) {
        let ids = self.with_deck(|deck| deck.picked_ids()).unwrap_or_default();
        if !self.effects().iter().any(|row| ids.contains(&row.element)) {
            return self.tell("Đối tượng này chưa có hoạt hình");
        }
        self.change_deck(|deck, _| deck.document.clear_animations(deck.view.slide(), &ids));
        self.tell("Đã gỡ hoạt hình khỏi đối tượng");
    }

    fn remove_effect(&self) {
        let Some(Timed { slide, row, .. }) = self.timed() else { return };
        self.slides_screen.pane.picked.take();
        self.change_deck(|deck, _| deck.document.remove_animation(slide, &row.element, &row.id));
    }

    fn shift_effect(&self, earlier: bool) {
        let Some(Timed { place, slide, .. }) = self.timed() else { return };
        self.change_deck(|deck, _| {
            if deck.document.move_animation(slide, place, earlier)? {
                self.slides_screen.pane.picked.replace(if earlier { place - 1 } else { place + 1 }.to_string());
            }
            Ok(())
        });
    }

    pub(super) fn select_effect(&self, value: &str) {
        let Some(row) = value.parse::<usize>().ok().and_then(|place| self.effects().into_iter().nth(place)) else { return };
        self.end_text();
        self.with_deck(|deck| deck.view.select(vec![row.element]));
        self.show_deck();
    }

    pub(super) fn effect_pane(&self) -> Shown {
        let picked = self.slides_screen.pane.picked.borrow().clone();
        let selected = self.with_deck(|deck| deck.picked_ids()).unwrap_or_default();
        let row = |(place, row): (usize, AnimationRow)| {
            let start = STARTS.iter().find(|(id, _)| *id == row.start).map_or(STARTS[0].1, |(_, label)| *label);
            let detail = format!("{}. {} ({}s) · {}", place + 1, self.text.t(row.label), super::menus::short(row.seconds), self.text.t(start));
            let value = place.to_string();
            PaneRow { label: row.name.into(), detail: detail.into(), on: value == picked || (picked.is_empty() && selected.contains(&row.element)), value: value.into(), ..PaneRow::default() }
        };
        Shown {
            title: self.text.t("Ngăn Hoạt hình (Animation Pane)"),
            empty: self.text.t("Trang chiếu này chưa có hoạt ảnh nào."),
            tools: vec![("Phát tất cả", "effect-play")],
            rows: self.effects().into_iter().enumerate().map(row).collect(),
        }
    }

    pub(super) fn timing_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::SlideAnimation => self.kind_rows(),
            Popup::SlideAnimations => self.timed().map_or_else(|| vec![heading(self.text.t("Đối tượng này chưa có hoạt hình"))], |timed| self.choice_rows(&timed)),
            _ => Vec::new(),
        }
    }

    fn kind_rows(&self) -> Vec<PopupRow> {
        let now = self.timed().map(|timed| timed.row.label);
        let group = |category: &Category| {
            let kinds = ANIMATIONS.iter().filter(|kind| kind.category == *category && kind.id != FREE_PATH).map(|kind| tool_row(&self.text.t(kind.label), &format!("effect-add:{}", kind.id), now == Some(kind.label)));
            std::iter::once(heading(self.text.t(category.label()))).chain(kinds).collect::<Vec<_>>()
        };
        let clear = self.lines(&[tool("Không có hoạt hình", "effect-clear")]);
        clear.into_iter().chain(Category::ALL.iter().flat_map(group)).collect()
    }

    fn choice_rows(&self, timed: &Timed) -> Vec<PopupRow> {
        let (now, title) = (&timed.timing, |text: &str| vec![heading(self.text.t(text))]);
        let turn = |label: &str, value: &str, on: bool| tool_row(&self.text.t(label), &format!("effect-is:{value}"), on);
        let has_way = animation(&timed.row.kind).is_some_and(|known| known.direction.is_some()) || !now.way.is_empty();
        let ways = if has_way { [title("Hướng"), self.picked_rows(&ANIMATION_WAYS, ("effect-way", &now.way))].concat() } else { Vec::new() };
        [
            vec![heading(self.text.fill("Tùy chọn Hoạt hình: {0}", &[&self.text.t(timed.row.label)]))],
            self.lines(&[tool("Độ trễ và thời lượng…", "effect-time"), tool("Di chuyển hoạt hình sớm hơn", "effect-earlier"), tool("Di chuyển hoạt hình muộn hơn", "effect-later"), tool("Xóa hoạt hình này", "effect-remove")]),
            title("Bắt đầu (Start):"),
            self.picked_rows(&STARTS, ("effect-start", &now.start)),
            ways,
            title("Văn bản động:"),
            self.picked_rows(&TEXT_MODES, ("effect-letters", &now.letters)),
            title("Sau khi diễn hoạt:"),
            self.picked_rows(&AFTER_CHOICES, ("effect-after", &now.after)),
            title("Lặp lại (Repeat):"),
            self.picked_rows(&REPEATS, ("effect-repeat", &now.repeat)),
            self.lines(&[Line::Rule]),
            vec![
                turn("Bắt đầu êm (Smooth Start - Easing In)", "smooth-start", now.smooth.0),
                turn("Kết thúc êm (Smooth End - Easing Out)", "smooth-end", now.smooth.1),
                turn("Nảy bật khi kết thúc (Bounce End)", "bounces", now.bounces),
                turn("Tự động đảo chiều (Auto-reverse khi hoàn thành)", "reverses", now.reverses),
            ],
            title("Bắt đầu hiệu ứng khi nhấp vào:"),
            self.trigger_rows(timed),
        ]
        .concat()
    }

    fn trigger_rows(&self, timed: &Timed) -> Vec<PopupRow> {
        let now = timed.timing.trigger.as_deref().unwrap_or_default();
        let names: Vec<(ElementId, String)> = self.with_deck(|deck| deck.document.named_elements(timed.slide)).unwrap_or_default();
        let others = names.iter().map(|(id, name)| tool_row(name, &format!("effect-trigger:{id}"), id.as_ref() == now));
        std::iter::once(tool_row(&self.text.t("(Theo chuỗi nhấp chuột mặc định)"), "effect-trigger:", now.is_empty())).chain(others).collect()
    }

    fn ask_timing(&self) {
        let Some(Timed { timing, .. }) = self.timed() else { return };
        self.ask_form(Form {
            title: "Định thời gian".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Độ trễ (Delay): (giây)", &super::menus::short(timing.delay)), text_field("Thời lượng (Duration): (giây)", &super::menus::short(timing.seconds))],
            submit: Box::new(|app, fields| {
                let (delay, seconds) = (typed(&fields[0].value).filter(|delay| DELAYS.contains(delay)), typed(&fields[1].value).filter(|seconds| SECONDS.contains(seconds)));
                let (Some(delay), Some(seconds)) = (delay, seconds) else { return Err(app.text.t("Độ trễ từ 0 đến 60 giây, thời lượng từ 0,1 đến 60 giây.")) };
                Ok(Box::new(move |app| app.retime(|timing| (timing.delay, timing.seconds) = (delay, seconds))))
            }),
        });
    }

    fn ask_dim(&self) {
        let Some(Timed { timing, .. }) = self.timed() else { return };
        self.ask_form(Form {
            title: "Đổi màu làm mờ (Dim to color)".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Màu mờ:", &timing.dim)],
            submit: Box::new(|app, fields| {
                let color = fields[0].value.trim().to_owned();
                if Color::parse(&color).is_none() {
                    return Err(app.text.t("Nhập mã màu, ví dụ #94A3B8."));
                }
                Ok(Box::new(move |app| app.retime(|timing| (timing.after, timing.dim) = (DIM.to_owned(), color))))
            }),
        });
    }
}
