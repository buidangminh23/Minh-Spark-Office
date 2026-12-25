use super::pane::{Shown, Side};
use super::tools::{heading, tool, tool_row};
use super::{Deck, FACTS};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{choice_field, text_field, Form, Paper, EDIT_FAILED};
use crate::{FormField, PaneRow, Popup, PopupRow};
use office_slide::{mail_address, today, web_address, ElementLink, HeaderFooter, LinkTarget, Master, DATE_FORMATS, LINK_KINDS, TEMPLATES};
use slint::SharedString;

const LONGEST_ROW: usize = 70;
const SECTIONS: &[Line] = &[tool("Thêm phần", "section:add"), tool("Đổi tên phần…", "section:rename"), Line::Rule, tool("Xóa phần", "section:remove"), tool("Xóa tất cả các phần", "section:remove-all")];

fn is_yes(field: &FormField) -> bool {
    field.picked == 1
}

fn shortened(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= LONGEST_ROW { line } else { line.chars().take(LONGEST_ROW).chain(['…']).collect() }
}

pub(super) fn read_slides(text: &str, count: usize) -> Option<Vec<usize>> {
    let place = |text: &str| text.trim().parse::<usize>().ok().filter(|number| (1..=count).contains(number));
    let mut slides = Vec::new();
    for part in text.split([',', ';']).filter(|part| !part.trim().is_empty()) {
        let (first, last) = part.split_once('-').unwrap_or((part, part));
        let (first, last) = (place(first)?, place(last)?);
        slides.extend(if first <= last { (first..=last).collect::<Vec<_>>() } else { (last..=first).rev().collect() }.into_iter().map(|number| number - 1));
        if slides.len() > count * 4 {
            return None;
        }
    }
    Some(slides).filter(|slides| !slides.is_empty())
}

impl App {
    pub(super) fn deck_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("find", _) => self.ask_find(),
            ("replace", _) => self.ask_replace(),
            ("header-footer", _) => self.ask_header_footer(),
            ("master", _) => self.ask_master(),
            ("section", "add") => self.restyle_deck(|deck, slide| deck.document.add_section(slide)),
            ("section", "rename") => self.rename_section(),
            ("section", "remove-all") => self.restyle_deck(|deck, slide| deck.document.remove_sections(slide, None)),
            ("section", _) => self.restyle_deck(|deck, slide| match deck.document.section_at(slide) {
                Some(section) => deck.document.remove_sections(slide, Some(&section.id)),
                None => Ok(()),
            }),
            ("template", _) => self.new_from_template(given),
            ("link", _) => self.link_tool(given),
            _ => return self.custom_show_tool(name, given),
        }
        true
    }

    pub(super) fn deck_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::SlideSections => self.lines(SECTIONS),
            Popup::SlideTemplates => TEMPLATES.iter().map(|template| tool_row(&self.text.t(template.name), &format!("template:{}", template.id), false)).collect(),
            Popup::SlideLinks => self.link_rows(),
            Popup::SlideShows => self.custom_show_rows(),
            _ => Vec::new(),
        }
    }

    fn new_from_template(&self, id: &str) {
        let Some(template) = TEMPLATES.iter().find(|template| template.id == id) else { return };
        match Deck::open(template.content.as_bytes()) {
            Ok(Some(deck)) => self.add_document(format!("{}{}", self.text.t(template.name), FACTS.ending), Paper::Slide(Box::new(deck))),
            Ok(None) | Err(_) => self.fail(EDIT_FAILED),
        }
    }

    pub(super) fn yes_no(&self, label: &str, now: bool) -> FormField {
        FormField { picked: i32::from(now), ..choice_field(label, ["Không", "Có"].map(|text| SharedString::from(self.text.t(text))).to_vec()) }
    }

    fn search_fields(&self) -> Vec<FormField> {
        let (wanted, exact) = self.slides_screen.pane.wanted.borrow().clone();
        vec![text_field("Tìm nội dung:", &wanted), self.yes_no("Khớp chính xác chữ hoa / chữ thường", exact)]
    }

    fn ask_find(&self) {
        self.end_text();
        self.ask_form(Form {
            title: "Tìm kiếm".into(),
            text: String::new(),
            agree: "Tìm kiếm",
            fields: self.search_fields(),
            submit: Box::new(|app, fields| {
                let wanted = fields[0].value.to_string();
                if wanted.is_empty() {
                    return Err(app.text.t("Nhập nội dung trước."));
                }
                let exact = is_yes(&fields[1]);
                Ok(Box::new(move |app| {
                    app.slides_screen.pane.wanted.replace((wanted, exact));
                    app.open_pane(Side::Found);
                }))
            }),
        });
    }

    fn ask_replace(&self) {
        self.end_text();
        let [find, exact] = <[FormField; 2]>::try_from(self.search_fields()).unwrap_or_default();
        self.ask_form(Form {
            title: "Tìm kiếm & Thay thế".into(),
            text: String::new(),
            agree: "Thay thế tất cả",
            fields: vec![find, text_field("Thay thế bằng:", ""), exact],
            submit: Box::new(|app, fields| {
                let (wanted, with, exact) = (fields[0].value.to_string(), fields[1].value.to_string(), is_yes(&fields[2]));
                if wanted.is_empty() {
                    return Err(app.text.t("Nhập nội dung trước."));
                }
                Ok(Box::new(move |app| app.replace_words(&wanted, &with, exact)))
            }),
        });
    }

    fn replace_words(&self, wanted: &str, with: &str, exact: bool) {
        let mut count = 0;
        self.restyle_deck(|deck, slide| {
            count = deck.document.replace_all(slide, wanted, with, exact)?;
            Ok(())
        });
        self.tell(&self.text.fill("Đã thay thế thành công {0} vị trí trong toàn bộ bài thuyết trình.", &[&count.to_string()]));
    }

    pub(super) fn found_pane(&self) -> Shown {
        let (wanted, exact) = self.slides_screen.pane.wanted.borrow().clone();
        let found = self.with_deck(|deck| deck.document.find(&wanted, exact)).unwrap_or_default();
        let count: usize = found.iter().map(|finding| finding.count).sum();
        let here = self.with_deck(|deck| deck.view.slide()).unwrap_or_default();
        let row = |finding: &office_slide::Finding| PaneRow {
            label: shortened(&finding.text).into(),
            detail: self.text.fill("Trang {0}", &[&(finding.slide + 1).to_string()]).into(),
            value: finding.slide.to_string().into(),
            on: finding.slide == here,
            ..PaneRow::default()
        };
        Shown { title: self.text.fill("Tìm thấy {0} kết quả:", &[&count.to_string()]), empty: self.text.t("Không tìm thấy nội dung này."), tools: vec![("Tìm kiếm…", "find"), ("Thay thế…", "replace")], rows: found.iter().map(row).collect() }
    }

    fn ask_header_footer(&self) {
        let Some((slide, now)) = self.with_deck(|deck| (deck.view.slide(), deck.document.header_footer(deck.view.slide()))) else { return };
        let scopes = ["Chỉ áp trang này", "Áp dụng cho tất cả"].map(|text| SharedString::from(self.text.t(text))).to_vec();
        let dates = ["Không", "Tự động cập nhật", "Cố định"].map(|text| SharedString::from(self.text.t(text))).to_vec();
        let shown = if now.shows_date { 1 + i32::from(now.is_fixed) } else { 0 };
        let format = if DATE_FORMATS.contains(&now.date_format.as_str()) { now.date_format.clone() } else { DATE_FORMATS[0].to_owned() };
        let fixed = if now.fixed_date.is_empty() { today(&format) } else { now.fixed_date.clone() };
        self.ask_form(Form {
            title: "Đầu trang và chân trang".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                FormField { picked: shown, ..choice_field("Ngày và giờ", dates) },
                text_field("Ngày cố định", &fixed),
                self.yes_no("Số trang chiếu", now.shows_number),
                text_field("Nội dung chân trang", if now.shows_footer { &now.footer } else { "" }),
                self.yes_no("Không hiện trên trang tiêu đề", now.skips_title),
                text_field("Ghi chú và tài liệu phát tay: Đầu trang", &now.notes_header),
                text_field("Ghi chú và tài liệu phát tay: Chân trang", &now.notes_footer),
                FormField { picked: 1, ..choice_field("Phạm vi", scopes) },
            ],
            submit: Box::new(move |_, fields| {
                let text = |index: usize| fields[index].value.trim().to_owned();
                let wanted = HeaderFooter {
                    shows_date: fields[0].picked > 0,
                    is_fixed: fields[0].picked == 2,
                    fixed_date: text(1),
                    shows_number: is_yes(&fields[2]),
                    shows_footer: !text(3).is_empty(),
                    footer: text(3),
                    skips_title: is_yes(&fields[4]),
                    notes_header: text(5),
                    notes_footer: text(6),
                    date_format: now.date_format.clone(),
                };
                let everywhere = is_yes(&fields[7]);
                Ok(Box::new(move |app| app.restyle_deck(|deck, _| deck.document.set_header_footer(slide, &wanted, everywhere))))
            }),
        });
    }

    fn ask_master(&self) {
        let now = self.with_deck(|deck| deck.document.master()).unwrap_or_default();
        self.ask_form(Form {
            title: "Quản Lý Bố Cục Gốc (Slide Master)".into(),
            text: String::new(),
            agree: "Lưu thiết lập Master",
            fields: vec![
                self.yes_no("Áp dụng Bố cục gốc lên toàn bộ bài thuyết trình", now.is_on),
                text_field("Tiêu đề trên cùng (Header / Tổ chức):", &now.header),
                text_field("Chân trang (Footer / Ghi chú bản quyền):", &now.footer),
                self.yes_no("Tự động đánh số trang ở góc dưới bên phải", now.shows_number),
            ],
            submit: Box::new(move |_, fields| {
                let wanted = Master { is_on: is_yes(&fields[0]), header: fields[1].value.trim().to_owned(), footer: fields[2].value.trim().to_owned(), shows_number: is_yes(&fields[3]), logo: now.logo.clone() };
                Ok(Box::new(move |app| app.restyle_deck(|deck, _| deck.document.set_master(&wanted))))
            }),
        });
    }

    fn rename_section(&self) {
        let Some(section) = self.with_deck(|deck| deck.document.section_at(deck.view.slide())).flatten() else { return self.tell("Trang này chưa thuộc phần nào.") };
        self.ask_name("Đổi tên phần", &section.name.clone(), move |deck, name| {
            let slide = deck.view.slide();
            deck.document.rename_section(slide, &section.id, name)
        });
    }

    fn link_rows(&self) -> Vec<PopupRow> {
        let now = self.with_deck(|deck| deck.picked().first().and_then(|element| ElementLink::of(element))).flatten();
        let kind = now.as_ref().map_or("", |link| link.target.name());
        let slides = self.with_deck(|deck| (0..deck.document.slide_count()).filter_map(|slide| deck.document.slide_key(slide)).collect::<Vec<_>>()).unwrap_or_default();
        let place = |(index, id): (usize, &String)| tool_row(&self.text.fill("Trang {0}", &[&(index + 1).to_string()]), &format!("link:slide:{id}"), now.as_ref().is_some_and(|link| link.target == LinkTarget::Slide(id.clone())));
        let kinds = LINK_KINDS.iter().filter(|(id, _)| *id != "slide").map(|(id, label)| {
            let label = self.text.t(label);
            tool_row(&if matches!(*id, "url" | "email") { format!("{label}…") } else { label }, &format!("link:{id}"), *id == kind)
        });
        let hover = now.as_ref().is_some_and(|link| link.on_hover);
        let mut rows: Vec<PopupRow> = std::iter::once(heading(self.text.t("Liên kết tới"))).chain(kinds).chain([heading(self.text.t("Trang chiếu trong bài"))]).chain(slides.iter().enumerate().map(place)).collect();
        if now.is_some() {
            rows.extend([heading(self.text.t("Kích hoạt khi")), tool_row(&self.text.t("Bấm chuột"), "link:on-click", !hover), tool_row(&self.text.t("Rê chuột qua"), "link:on-hover", hover)]);
            rows.extend(self.lines(&[Line::Rule, tool("Gỡ liên kết", "link:none")]));
        }
        rows
    }

    fn link_tool(&self, given: &str) {
        let now = self.with_deck(|deck| deck.picked().first().map(|element| ElementLink::of(element))).flatten();
        let Some(now) = now else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        let target = match given.split_once(':').unwrap_or((given, "")) {
            ("url" | "email", _) => return self.ask_address(given == "email", now),
            ("slide", id) => LinkTarget::Slide(id.to_owned()),
            ("next", _) => LinkTarget::Next,
            ("prev", _) => LinkTarget::Previous,
            ("first", _) => LinkTarget::First,
            ("last", _) => LinkTarget::Last,
            ("end", _) => LinkTarget::End,
            ("on-click" | "on-hover", _) => {
                let Some(link) = now else { return };
                return self.link_objects(Some(ElementLink { on_hover: given == "on-hover", ..link }));
            }
            _ => return self.link_objects(None),
        };
        let (tip, on_hover) = now.map(|link| (link.tip, link.on_hover)).unwrap_or_default();
        self.link_objects(Some(ElementLink { target, tip, on_hover }));
    }

    fn link_objects(&self, link: Option<ElementLink>) {
        self.end_text();
        self.on_picked(|deck, slide, ids| deck.document.set_link(slide, ids, link.as_ref()));
    }

    fn ask_address(&self, is_mail: bool, now: Option<ElementLink>) {
        let address = match now.as_ref().map(|link| &link.target) {
            Some(LinkTarget::Web(url)) if !is_mail => url.clone(),
            Some(LinkTarget::Email(url)) if is_mail => url.trim_start_matches("mailto:").to_owned(),
            _ => String::new(),
        };
        let (tip, on_hover) = now.map(|link| (link.tip, link.on_hover)).unwrap_or_default();
        self.ask_form(Form {
            title: "Liên kết và hành động".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field(if is_mail { "Địa chỉ email" } else { "Địa chỉ" }, &address), text_field("Mẹo màn hình (ScreenTip)", &tip)],
            submit: Box::new(move |app, fields| {
                let read = if is_mail { mail_address } else { web_address };
                let Some(url) = read(&fields[0].value) else { return Err(app.text.t(if is_mail { "Nhập địa chỉ email đầy đủ, ví dụ an@example.com." } else { "Nhập địa chỉ web, ví dụ https://example.com." })) };
                let link = ElementLink { target: if is_mail { LinkTarget::Email(url) } else { LinkTarget::Web(url) }, tip: fields[1].value.trim().to_owned(), on_hover };
                Ok(Box::new(move |app| app.link_objects(Some(link))))
            }),
        });
    }
}
