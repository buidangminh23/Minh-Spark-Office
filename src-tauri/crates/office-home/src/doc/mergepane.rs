use super::mergelist::{at, Merge};
use super::reviewpane::{cut, Shown, Side};
use crate::app::App;
use crate::desk::{choice_field, text_field, Form};
use crate::{PaneRow, Popup};
use office_doc::{MergeKind, Recipients, StdField, Trouble};

const PEOPLE_AT_ONCE: usize = 100;
const MOST_FOUND: usize = 50;
const MOST_TROUBLES: usize = 200;
const SHOWN_CELLS: usize = 4;
const BACK: &str = "back";
const NEXT: &str = "next";

fn summary(list: &Recipients, row: usize) -> String {
    let cells = list.rows.get(row).into_iter().flatten().filter(|cell| !cell.is_empty()).take(SHOWN_CELLS);
    cut(&cells.map(String::as_str).collect::<Vec<_>>().join(" · "))
}

fn row_of(trouble: &Trouble) -> Option<usize> {
    match trouble {
        Trouble::Missing(row, _) | Trouble::WrongMail(row, _) | Trouble::NoMail(row) => Some(*row),
        _ => None,
    }
}

impl App {
    pub(super) fn merge_look_act(&self, verb: &str, rest: &str) -> bool {
        match verb {
            "people" => {
                if self.with_list(|_| ()).is_some() {
                    self.toggle_doc_pane(Side::People);
                }
            }
            "lit" => {
                self.with_merge(|merge| merge.lit = !merge.lit);
                self.show_writing();
            }
            "preview" => {
                let shown = self.with_merge(|merge| merge.shown).flatten();
                if shown.is_none() { self.show_record(0) } else { self.hide_records() }
            }
            "go" => self.step_record(rest),
            "find" => self.ask_recipient(),
            "check" => self.check_merge(),
            "picked" => self.act_on_recipient(rest),
            _ => return false,
        }
        true
    }

    fn hide_records(&self) {
        self.with_merge(|merge| merge.shown = None);
        self.show_writing();
    }

    fn show_record(&self, position: usize) {
        let Some(count) = self.with_list(|list| list.active().len()) else { return };
        if count == 0 {
            return self.fail("Không có người nhận nào được chọn");
        }
        let position = position.min(count - 1);
        self.with_merge(|merge| merge.shown = Some(position));
        self.tell(&self.text.fill("Bản ghi {0}/{1}", &[&(position + 1).to_string(), &count.to_string()]));
        self.show_writing();
    }

    fn step_record(&self, step: &str) {
        let now = self.with_merge(|merge| merge.shown).flatten();
        self.show_record(match step {
            "first" => 0,
            "last" => usize::MAX,
            "back" => now.unwrap_or_default().saturating_sub(1),
            _ => now.map_or(0, |now| now + 1),
        });
    }

    fn show_row(&self, row: usize) {
        match self.with_list(|list| list.active().iter().position(|active| *active == row)).flatten() {
            Some(position) => self.show_record(position),
            None => self.fail("Bản ghi này đang bị bỏ chọn trong danh sách người nhận"),
        }
    }

    fn act_on_recipient(&self, verb: &str) {
        let Some(row) = self.picked_index() else { return };
        match verb {
            "toggle" => self.change_list(|list| list.toggle(row)),
            "edit" => self.ask_person(Some(row), 0),
            _ => self.show_row(row),
        }
    }

    fn ask_recipient(&self) {
        let Some(headers) = self.merge_headers() else { return };
        let places = std::iter::once(self.text.t("Mọi trường")).chain(headers).map(Into::into).collect();
        self.ask_form(Form {
            title: "Tìm người nhận".into(),
            text: String::new(),
            agree: "Tìm",
            fields: vec![text_field("Tìm", ""), choice_field("Tìm trong", places)],
            submit: Box::new(|app, fields| {
                let mut found = app.with_list(|list| list.find(&fields[0].value, at(&fields[1]).checked_sub(1))).unwrap_or_default();
                if found.is_empty() {
                    return Err(app.text.t("Không tìm thấy."));
                }
                found.truncate(MOST_FOUND);
                Ok(Box::new(move |app| {
                    app.with_merge(|merge| merge.found = found);
                    app.open_doc_pane(Side::Found);
                }))
            }),
        });
    }

    pub(super) fn mail_column(&self) -> Option<usize> {
        let saved = self.page_setting("mergeEmail")["to"].as_str().map(str::to_owned);
        self.with_merge(|merge| {
            let list = merge.list.as_ref()?;
            saved.and_then(|name| list.column(&name)).or(list.map[StdField::Email as usize])
        })
        .flatten()
    }

    fn check_merge(&self) {
        let is_mail = MergeKind::parse(&self.page_text("mergeType", "")) == MergeKind::Emails;
        let mail = is_mail.then(|| self.mail_column());
        let checked = self.with_writing(|writing| {
            let mut troubles = writing.document.merge_troubles(writing.merge.list.as_ref()?, mail);
            troubles.truncate(MOST_TROUBLES);
            writing.merge.troubles = troubles;
            Some(())
        });
        match checked.flatten() {
            Some(()) => self.open_doc_pane(Side::Troubles),
            None => self.fail(super::mergelist::NO_LIST),
        }
    }

    fn trouble_text(&self, trouble: &Trouble) -> String {
        match trouble {
            Trouble::UnknownField(name) => self.text.fill("Trường «{0}» không có trong danh sách người nhận", &[name]),
            Trouble::UnknownRuleField(name) => self.text.fill("Quy tắc dùng trường «{0}» không có trong danh sách", &[name]),
            Trouble::Unmapped(label) => self.text.fill("{0} chưa ghép được cột nào, mở Khớp trường để chọn cột", &[&self.text.t(label)]),
            Trouble::NobodyPicked => self.text.t("Không có người nhận nào được chọn"),
            Trouble::Missing(_, fields) => self.text.fill("Thiếu dữ liệu: {0}", &[&fields.iter().map(|field| format!("«{field}»")).collect::<Vec<_>>().join(", ")]),
            Trouble::WrongMail(_, address) => self.text.fill("Địa chỉ email không hợp lệ: {0}", &[address]),
            Trouble::NoMail(_) => self.text.t("Thiếu địa chỉ email"),
        }
    }

    fn record_name(&self, row: usize) -> String {
        self.text.fill("Bản ghi {0}", &[&(row + 1).to_string()])
    }

    fn recipient_row(&self, list: &Recipients, row: usize, shown: Option<usize>) -> PaneRow {
        let faded = list.excluded.contains(&row);
        let name = self.record_name(row);
        let detail = if faded { format!("{name} · {}", self.text.t("bỏ chọn")) } else { name };
        PaneRow { label: summary(list, row).into(), detail: detail.into(), value: row.to_string().into(), on: shown == Some(row), faded, ..PaneRow::default() }
    }

    fn people_shown(&self, merge: &Merge) -> Shown {
        let empty = Recipients::default();
        let list = merge.list.as_ref().unwrap_or(&empty);
        let active = list.active();
        let shown = merge.shown.and_then(|position| active.get(position).copied());
        let first = merge.page * PEOPLE_AT_ONCE;
        let last = (first + PEOPLE_AT_ONCE).min(list.rows.len());
        let turn = |label: &str, value: &str| PaneRow { label: self.text.t(label).into(), value: value.into(), ..PaneRow::default() };
        let back = (first > 0).then(|| turn("Những người trước", BACK));
        let next = (last < list.rows.len()).then(|| turn("Những người sau", NEXT));
        Shown {
            title: self.text.fill("Người nhận ({0}/{1})", &[&active.len().to_string(), &list.rows.len().to_string()]),
            empty: self.text.t("Chưa có danh sách người nhận."),
            tools: if list.rows.is_empty() { vec![("Chọn tệp…", "list-file")] } else { vec![("Chọn tất cả", "all-on"), ("Bỏ chọn tất cả", "all-off")] },
            rows: back.into_iter().chain((first..last).map(|row| self.recipient_row(list, row, shown))).chain(next).collect(),
        }
    }

    fn found_shown(&self, merge: &Merge) -> Shown {
        let rows = merge.list.iter().flat_map(|list| merge.found.iter().map(|row| self.recipient_row(list, *row, None))).collect();
        Shown { title: self.text.t("Tìm người nhận"), empty: self.text.t("Không tìm thấy."), tools: vec![("Tìm lại…", "find")], rows }
    }

    fn troubles_shown(&self, merge: &Merge) -> Shown {
        let row = |trouble: &Trouble| {
            let record = row_of(trouble);
            PaneRow { label: self.trouble_text(trouble).into(), detail: record.map(|row| self.record_name(row)).unwrap_or_default().into(), value: record.map(|row| row.to_string()).unwrap_or_default().into(), ..PaneRow::default() }
        };
        Shown { title: self.text.t("Kiểm tra lỗi trộn thư"), empty: self.text.t("Không thấy lỗi. Có thể hoàn tất trộn thư."), tools: vec![("Kiểm tra lại", "check")], rows: merge.troubles.iter().map(row).collect() }
    }

    fn drafts_shown(&self, merge: &Merge) -> Shown {
        let next = merge.drafts.iter().position(|draft| !draft.opened);
        let rows = merge.drafts.iter().enumerate().map(|(index, draft)| PaneRow { label: draft.to.as_str().into(), detail: draft.subject.as_str().into(), value: index.to_string().into(), on: next == Some(index), faded: draft.opened, ..PaneRow::default() });
        let opened = merge.drafts.iter().filter(|draft| draft.opened).count();
        Shown {
            title: self.text.fill("Thư nháp đã mở ({0}/{1})", &[&opened.to_string(), &merge.drafts.len().to_string()]),
            empty: self.text.t("Chưa có thư nào."),
            tools: if next.is_some() { vec![("Mở thư tiếp theo", "mail-next")] } else { Vec::new() },
            rows: rows.collect(),
        }
    }

    fn books_shown(&self, merge: &Merge) -> Shown {
        let row = |(index, (_, name)): (usize, &(String, String))| PaneRow { label: name.as_str().into(), value: index.to_string().into(), ..PaneRow::default() };
        Shown { title: self.text.t("Chọn bảng tính"), empty: self.text.t("Chưa có bảng tính nào."), tools: vec![("Chọn tệp…", "list-file")], rows: merge.books.iter().enumerate().map(row).collect() }
    }

    pub(super) fn merge_shown(&self, side: Side) -> Shown {
        let shown = self.with_merge(|merge| match side {
            Side::Books => self.books_shown(merge),
            Side::Found => self.found_shown(merge),
            Side::Troubles => self.troubles_shown(merge),
            Side::Drafts => self.drafts_shown(merge),
            _ => self.people_shown(merge),
        });
        shown.unwrap_or_default()
    }

    fn turn_people(&self, is_next: bool) {
        self.with_merge(|merge| merge.page = if is_next { merge.page + 1 } else { merge.page.saturating_sub(1) });
        self.show_writing();
    }

    pub(super) fn pick_in_merge(&self, value: &str, (x, y): (f32, f32)) {
        let index = value.parse::<usize>().ok();
        match (self.doc_side(), index) {
            (Side::People, None) => self.turn_people(value == NEXT),
            (Side::People, Some(_)) => self.show_popup(Popup::OnRecipient, x, y),
            (Side::Books, Some(index)) => self.take_book(index),
            (Side::Drafts, Some(index)) => self.open_draft(index),
            (_, Some(row)) => self.show_row(row),
            (_, None) => {}
        }
    }
}
