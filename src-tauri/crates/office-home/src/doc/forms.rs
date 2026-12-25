use super::menus::{MARGINS, MIRRORED, MIRRORED_MARGINS};
use crate::app::App;
use crate::desk::{text_field, Form};
use office_doc::MarkKind;
use serde_json::json;

pub(super) const PER_CM: f64 = 96.0 / 2.54;
const WIDEST_CM: f64 = 15.0;
const LINK_KINDS: [&str; 5] = ["http:", "https:", "mailto:", "tel:", "#"];
const MOST_ROWS: usize = 200;
const MOST_COLUMNS: usize = 20;
const LEAST_WIDTH_CM: f64 = 2.0;

pub(super) fn typed(value: &str) -> Option<f64> {
    value.trim().replace(',', ".").parse::<f64>().ok().filter(|value| (0.0..=WIDEST_CM).contains(value))
}

pub(super) fn shown_cm(pixels: f64) -> String {
    ((pixels / PER_CM * 100.0).round() / 100.0).to_string().replace('.', ",")
}

fn is_mail(address: &str) -> bool {
    let Some((name, host)) = address.split_once('@') else { return false };
    let dotted = host.split_once('.').is_some_and(|(site, end)| !site.is_empty() && !end.is_empty());
    !name.is_empty() && dotted && !host.contains('@') && !address.contains(char::is_whitespace)
}

fn with_scheme(address: &str) -> String {
    let address = address.trim();
    let known = |start: &&str| address.get(..start.len()).is_some_and(|begin| begin.eq_ignore_ascii_case(start));
    if LINK_KINDS.iter().any(known) {
        address.to_owned()
    } else if is_mail(address) {
        format!("mailto:{address}")
    } else {
        format!("https://{address}")
    }
}

impl App {
    pub(super) fn ask_link(&self) {
        self.look_at_doc(|writing, _| {
            writing.document.pick_link();
        });
        let Some((address, empty)) = self.with_writing(|writing| {
            let marks = writing.document.typing_marks();
            (marks.attr(MarkKind::Link, "href").unwrap_or_default(), writing.document.selection().is_empty())
        }) else {
            return;
        };
        let linked = !address.is_empty();
        let mut fields = vec![text_field("Địa chỉ liên kết", &address)];
        if empty {
            fields.push(text_field("Chữ hiển thị (bỏ trống thì dùng địa chỉ)", ""));
        }
        self.ask_form(Form {
            title: "Chèn liên kết".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields,
            submit: Box::new(move |app, fields| {
                if fields[0].value.trim().is_empty() {
                    if linked {
                        return Ok(Box::new(|app| app.change_doc(office_doc::Document::remove_link)));
                    }
                    return Err(app.text.t("Nhập địa chỉ liên kết."));
                }
                let address = with_scheme(&fields[0].value);
                let words = fields.get(1).map(|field| field.value.trim().to_owned()).unwrap_or_default();
                Ok(Box::new(move |app| app.put_link(&address, &words)))
            }),
        });
    }

    fn put_link(&self, address: &str, words: &str) {
        self.change_doc(|document| {
            document.as_one(|document| {
                if !words.is_empty() {
                    let start = document.selection().head.clone();
                    document.type_text(words);
                    let end = document.selection().head.clone();
                    document.select(office_doc::Selection { anchor: start, head: end });
                }
                document.set_link(address);
                let end = document.selection().ordered().1.clone();
                document.select(office_doc::Selection::caret(end));
            });
        });
    }

    pub(super) fn put_table(&self, size: &str) {
        let parsed = size.split_once('x').and_then(|(rows, columns)| Some((rows.parse().ok()?, columns.parse().ok()?)));
        if let Some((rows, columns)) = parsed {
            return self.change_doc(|document| document.insert_table(rows, columns));
        }
        self.ask_form(Form {
            title: "Chèn bảng".into(),
            text: String::new(),
            agree: "Chèn bảng",
            fields: vec![text_field("Số hàng", "3"), text_field("Số cột", "3")],
            submit: Box::new(|app, fields| {
                let sizes: Vec<usize> = fields.iter().filter_map(|field| field.value.trim().parse().ok()).collect();
                let [rows @ 1..=MOST_ROWS, columns @ 1..=MOST_COLUMNS] = sizes[..] else { return Err(app.text.t("Nhập từ 1 đến 200 hàng và từ 1 đến 20 cột.")) };
                Ok(Box::new(move |app| app.change_doc(|document| document.insert_table(rows, columns))))
            }),
        });
    }

    fn put_margins(&self, [top, right, bottom, left]: [f64; 4]) {
        self.change_doc(|document| document.set_page("margins", &json!({ "top": top, "right": right, "bottom": bottom, "left": left })));
    }

    fn put_ready_margins(&self, [top, right, bottom, left]: [f64; 4], mirrored: bool) {
        self.put_page(json!({ "margins": { "top": top, "right": right, "bottom": bottom, "left": left }, "gutter": 0, "mirrorMargins": mirrored }));
    }

    pub(super) fn pick_margins(&self, value: &str) {
        if value == MIRRORED {
            return self.put_ready_margins(MIRRORED_MARGINS, true);
        }
        if let Some((_, margins)) = value.parse::<usize>().ok().and_then(|index| MARGINS.get(index)) {
            return self.put_ready_margins(*margins, false);
        }
        let now = self.with_writing(|writing| writing.document.page().json("margins")).flatten().unwrap_or_default();
        let field = |label: &str, side: &str| text_field(label, &shown_cm(now[side].as_f64().unwrap_or(96.0)));
        let across = self.with_writing(|writing| f64::from(writing.view.page_width()) / PER_CM).unwrap_or_default();
        self.ask_form(Form {
            title: "Lề trang".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![field("Trên (cm)", "top"), field("Phải (cm)", "right"), field("Dưới (cm)", "bottom"), field("Trái (cm)", "left")],
            submit: Box::new(move |app, fields| {
                let sides: Vec<f64> = fields.iter().filter_map(|field| typed(&field.value)).collect();
                let [top, right, bottom, left] = sides[..] else { return Err(app.text.t("Mỗi lề phải là số từ 0 đến 15 cm.")) };
                if left + right > across - LEAST_WIDTH_CM {
                    return Err(app.text.t("Lề trái và lề phải quá rộng so với khổ giấy."));
                }
                Ok(Box::new(move |app| app.put_margins([top, right, bottom, left].map(|side| (side * PER_CM).round()))))
            }),
        });
    }

    pub(super) fn ask_doc_page(&self) {
        let pages = self.docs().get_pages();
        self.ask_form(Form {
            title: "Đi tới trang".into(),
            text: String::new(),
            agree: "Đi tới",
            fields: vec![text_field("Số trang", &self.docs().get_page().to_string())],
            submit: Box::new(move |app, fields| match fields[0].value.trim().parse::<usize>() {
                Ok(page) if (1..=pages as usize).contains(&page) => Ok(Box::new(move |app| app.look_at_doc(|writing, _| writing.view.show_page(page - 1)))),
                _ => Err(app.text.fill("Nhập số trang từ 1 đến {0}.", &[&pages.to_string()])),
            }),
        });
    }

    pub(super) fn show_counts(&self) {
        let Some(counts) = self.with_writing(|writing| writing.document.counts()) else { return };
        let pages = self.docs().get_pages();
        let numbers = [pages as usize, counts.words, counts.characters, counts.characters_without_spaces, counts.paragraphs].map(|number| number.to_string());
        self.ask_form(Form {
            title: "Đếm từ".into(),
            text: self.text.fill("Trang: {0}\nTừ: {1}\nKý tự (tính cả khoảng trắng): {2}\nKý tự (không tính khoảng trắng): {3}\nĐoạn văn: {4}", &numbers.each_ref().map(String::as_str)),
            agree: "Xong",
            fields: Vec::new(),
            submit: Box::new(|_, _| Ok(Box::new(|_| {}))),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bare_address_gets_its_scheme() {
        assert_eq!(with_scheme(" example.com/a "), "https://example.com/a");
        assert_eq!(with_scheme("a@example.com"), "mailto:a@example.com");
        assert_eq!(with_scheme("http://example.com"), "http://example.com");
        assert_eq!(with_scheme("example.com:8080/a"), "https://example.com:8080/a");
        assert_eq!(with_scheme("javascript:alert(1)"), "https://javascript:alert(1)");
        assert_eq!(with_scheme("TEL:123"), "TEL:123");
    }

    #[test]
    fn centimetres_are_shown_the_vietnamese_way() {
        assert_eq!(shown_cm(96.0), "2,54");
        assert_eq!(typed("1,5"), Some(1.5));
        assert_eq!(typed("-1"), None);
    }
}
