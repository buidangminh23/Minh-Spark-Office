use super::forms::typed;
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{Popup, PopupRow};
use office_slide::{Passing, PassingChange, TransitionGroup, MORPH_MODES, SOUNDS, TRANSITIONS, TRANSITION_WAYS};

const MORPH: &str = "morph";
const SECONDS: std::ops::RangeInclusive<f64> = 0.1..=10.0;
const LONGEST_WAIT: f64 = 400.0;

impl App {
    pub(super) fn picked_rows(&self, choices: &[(&str, &str)], (value, now): (&str, &str)) -> Vec<PopupRow> {
        choices.iter().map(|(id, label)| tool_row(&self.text.t(label), &format!("{value}:{id}"), *id == now)).collect()
    }

    fn slide_passing(&self) -> Option<Passing> {
        self.with_deck(|deck| deck.document.passing(deck.view.slide()))
    }

    fn change_passing(&self, changes: &[PassingChange]) {
        self.change_deck(|deck, _| deck.document.set_passing(deck.view.slide(), changes));
        self.play_passing();
    }

    pub(super) fn effect_tool(&self, name: &str, given: &str) -> bool {
        let given = given.to_owned();
        match name {
            "passing" => self.change_passing(&[PassingChange::Kind(given)]),
            "passing-way" => self.change_passing(&[PassingChange::Way(given)]),
            "passing-mode" => self.change_passing(&[PassingChange::Mode(given)]),
            "passing-sound" => {
                self.change_passing(&[PassingChange::Sound(given)]);
                self.hear_passing();
            }
            "passing-loop" => self.change_passing(&[PassingChange::Loops(!self.slide_passing().is_some_and(|passing| passing.loops))]),
            "passing-time" => self.ask_passing(),
            "passing-spread" => {
                self.change_deck(|deck, _| deck.document.spread_passing(deck.view.slide()));
                self.tell("Đã áp dụng hiệu ứng chuyển tiếp cho tất cả các trang");
            }
            "passing-play" => {
                let (is_heard, is_seen) = (self.hear_passing(), self.play_passing());
                if !is_heard && !is_seen {
                    self.tell("Trang chiếu này chưa có hiệu ứng chuyển tiếp.");
                }
            }
            _ => return false,
        }
        true
    }

    pub(super) fn effect_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let Some(now) = self.slide_passing() else { return Vec::new() };
        match popup {
            Popup::SlideTransition => {
                let group = |group: &TransitionGroup| {
                    let kinds = TRANSITIONS.iter().filter(|kind| kind.group == *group).map(|kind| tool_row(&self.text.t(kind.label), &format!("passing:{}", kind.id), kind.id == now.kind));
                    std::iter::once(heading(self.text.t(group.label()))).chain(kinds).collect::<Vec<_>>()
                };
                TransitionGroup::ALL.iter().flat_map(group).collect()
            }
            Popup::SlideWays => {
                let ways = if now.kind == MORPH { self.picked_rows(&MORPH_MODES, ("passing-mode", &now.mode)) } else { self.picked_rows(&TRANSITION_WAYS, ("passing-way", &now.way)) };
                [vec![heading(self.text.t("Tùy chọn hiệu ứng"))], ways, self.lines(&[Line::Rule, tool("Thời lượng và chuyển trang…", "passing-time")])].concat()
            }
            Popup::SlideSounds => [self.picked_rows(&SOUNDS, ("passing-sound", &now.sound)), self.lines(&[Line::Rule]), vec![tool_row(&self.text.t("Lặp lại cho đến âm thanh sau"), "passing-loop", now.loops)]].concat(),
            _ => Vec::new(),
        }
    }

    fn ask_passing(&self) {
        let Some(now) = self.slide_passing() else { return };
        let after = if now.after > 0.0 { super::menus::short(now.after) } else { String::new() };
        self.ask_form(Form {
            title: "Thời lượng và chuyển trang".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Thời lượng: (giây)", &super::menus::short(now.seconds)), self.yes_no("Khi bấm chuột", now.on_click), text_field("Sau: (giây)", &after)],
            submit: Box::new(|app, fields| {
                let seconds = typed(&fields[0].value).filter(|seconds| SECONDS.contains(seconds));
                let after = if fields[2].value.trim().is_empty() { Some(0.0) } else { typed(&fields[2].value).filter(|after| (0.0..=LONGEST_WAIT).contains(after)) };
                let (Some(seconds), Some(after)) = (seconds, after) else { return Err(app.text.t("Thời lượng từ 0,1 đến 10 giây, thời gian chờ từ 0 đến 400 giây.")) };
                let changes = [PassingChange::Seconds(seconds), PassingChange::OnClick(fields[1].picked == 1), PassingChange::After(after)];
                Ok(Box::new(move |app| app.change_passing(&changes)))
            }),
        });
    }
}
