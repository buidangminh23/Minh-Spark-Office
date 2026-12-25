use super::pane::{Shown, Side};
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::PaneRow;
use office_slide::{AccessIssue, AccessRule, Severity, Slip};

const REPEATED: &str = "Từ bị lặp liên tiếp";
const MISSPELLED: &str = "Có thể sai chính tả: nên dùng “{0}”";
const LONGEST_WORDS: usize = 2000;
const KIND_NAMES: [(&str, &str); 8] = [
    ("image", "Hình ảnh"),
    ("chart", "Biểu đồ"),
    ("smartart", "SmartArt"),
    ("3d", "Mô hình 3D"),
    ("qr", "Mã QR"),
    ("icon", "Biểu tượng"),
    ("video", "Video"),
    ("cameo", "Camera"),
];

fn place(slide: usize, element: &str) -> String {
    format!("{slide}:{element}")
}

fn kind_name(value: &str) -> &str {
    KIND_NAMES.iter().find(|(kind, _)| *kind == value).map_or(value, |(_, name)| name)
}

impl App {
    pub(super) fn review_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("access", _) => self.toggle_pane(Side::Access),
            ("spelling", _) => self.toggle_pane(Side::Spelling),
            ("alt-text", _) => self.ask_alt_text(),
            _ => return false,
        }
        true
    }

    pub(super) fn go_to_object(&self, value: &str) {
        let (slide, element) = value.split_once(':').unwrap_or((value, ""));
        let slide = slide.parse().unwrap_or_default();
        self.end_text();
        self.look_at_deck(|deck, _| {
            deck.view.show_slide(&mut deck.document, slide);
            let found = deck.document.slide(deck.view.slide())?.elements.iter().find(|one| one.id.as_ref() == element).map(|one| one.id.clone());
            deck.view.select(found.into_iter().collect());
            Ok(())
        });
    }

    fn access_row(&self, issue: &AccessIssue, picked: &str) -> PaneRow {
        let shown = |value: &String| match issue.rule {
            AccessRule::MediaCaption => self.text.t(value),
            AccessRule::AltText => self.text.t(kind_name(value)),
            _ => value.clone(),
        };
        let values: Vec<String> = issue.values.iter().map(shown).collect();
        let values: Vec<&str> = values.iter().map(String::as_str).collect();
        let value = place(issue.slide, issue.element.as_deref().unwrap_or_default());
        let label = format!("{}\n{}", self.text.fill(issue.rule.message(), &values), self.text.t(issue.rule.fix()));
        PaneRow { label: label.into(), detail: self.text.t(issue.rule.label()).into(), on: picked == value, value: value.into(), ..PaneRow::default() }
    }

    pub(super) fn access_pane(&self) -> Shown {
        let (issues, has_picked) = self.with_deck(|deck| (deck.document.access_issues(), !deck.view.selection().is_empty())).unwrap_or_default();
        let picked = self.slides_screen.pane.picked.borrow();
        let group = |(severity, label): &(Severity, &str)| {
            let found: Vec<_> = issues.iter().filter(|issue| issue.rule.severity() == *severity).collect();
            let title = (!found.is_empty()).then(|| PaneRow { title: true, label: format!("{} ({})", self.text.t(label), found.len()).into(), ..PaneRow::default() });
            title.into_iter().chain(found.into_iter().map(|issue| self.access_row(issue, &picked))).collect::<Vec<_>>()
        };
        Shown {
            title: self.text.t("Trợ năng"),
            empty: self.text.t("Không phát hiện vấn đề trợ năng nào. Người dùng khuyết tật sẽ đọc được bài này."),
            tools: if has_picked { vec![("Sửa văn bản thay thế", "alt-text")] } else { Vec::new() },
            rows: Severity::ALL.iter().flat_map(group).collect(),
        }
    }

    pub(super) fn spelling_pane(&self) -> Shown {
        let slips = self.with_deck(|deck| deck.document.slips()).unwrap_or_default();
        let picked = self.slides_screen.pane.picked.borrow();
        let row = |(index, slip): (usize, &Slip)| {
            let value = format!("{}:{index}", place(slip.slide, &slip.element));
            let reason = if slip.is_repeat { self.text.t(REPEATED) } else { self.text.fill(MISSPELLED, &[&slip.better.to_lowercase()]) };
            let label = self.text.fill("Trang {0}: “{1}” → “{2}”", &[&(slip.slide + 1).to_string(), &slip.text, &slip.better]);
            PaneRow { label: label.into(), detail: reason.into(), on: *picked == value, value: value.into(), ..PaneRow::default() }
        };
        let title = (!slips.is_empty()).then(|| PaneRow { title: true, label: self.text.fill("Tìm thấy {0} chỗ cần xem lại:", &[&slips.len().to_string()]).into(), ..PaneRow::default() });
        Shown {
            title: self.text.t("Chính tả"),
            empty: self.text.t("Kiểm tra chính tả hoàn tất: không thấy lỗi nào."),
            tools: Vec::new(),
            rows: title.into_iter().chain(slips.iter().enumerate().map(row)).collect(),
        }
    }

    fn ask_alt_text(&self) {
        let picked = self.with_deck(|deck| Some((deck.view.slide(), deck.picked().into_iter().next()?))).flatten();
        let Some((slide, element)) = picked else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        let words = ["altText", "alt"].into_iter().find_map(|key| element.fields.text(key)).unwrap_or_default();
        self.ask_form(Form {
            title: "Văn bản thay thế".into(),
            text: self.text.t("Mô tả đối tượng cho người dùng trình đọc màn hình (1-2 câu)."),
            agree: "Áp dụng",
            fields: vec![text_field("Văn bản thay thế", &words), self.yes_no("Đánh dấu là trang trí", element.fields.flag("decorative"))],
            submit: Box::new(move |_, fields| {
                let words: String = fields[0].value.trim().chars().take(LONGEST_WORDS).collect();
                let (id, is_decorative) = (element.id.clone(), fields[1].picked == 1);
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.describe(slide, &id, (&words, is_decorative)))))
            }),
        });
    }
}
