use super::attrs::Attrs;
use super::build::{field, pieces, run};
use super::inline::bookmark_name;
use super::Writer;
use crate::json::kind;
use crate::time::iso;
use crate::xml::Element;
use serde_json::Value;

const SIGNATURES: [(&str, &str); 5] = [("signature", "Chữ ký"), ("initials", "Chữ ký tắt"), ("name", "Họ và tên"), ("date", "Ngày ký"), ("text", "Nội dung khác")];
const MERGES: [(&str, &str); 9] = [
    ("address", "Khối địa chỉ"), ("greeting", "Dòng chào"), ("if", "Nếu…Thì…Không thì"), ("recnum", "Số bản ghi"), ("seqnum", "Số thứ tự trộn"), ("skipif", "Bỏ qua bản ghi nếu"), ("nextif", "Bản ghi tiếp nếu"),
    ("next", "Bản ghi tiếp"), ("fillin", "Điền khi trộn"),
];
const NOT_FOUND: &str = "[không tìm thấy]";
const DATES: [(&str, &str); 13] = [
    ("short", "dd/MM/yyyy"), ("dash", "dd-MM-yyyy"), ("iso", "yyyy-MM-dd"), ("long", "'ngày' d 'tháng' M 'năm' yyyy"), ("long-cap", "'Ngày' d 'tháng' M 'năm' yyyy"), ("weekday", "dddd, 'ngày' d 'tháng' M 'năm' yyyy"),
    ("place", "'Hà Nội, ngày' d 'tháng' M 'năm' yyyy"), ("month", "'tháng' M 'năm' yyyy"), ("month-short", "MM/yyyy"), ("en-long", "MMMM d, yyyy"), ("en-short", "M/d/yyyy"), ("time", "HH:mm"), ("time-seconds", "HH:mm:ss"),
];
const DATE_TIME: &str = "HH:mm dd/MM/yyyy";
const WEEKDAYS: [&str; 7] = ["Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư"];
const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MS_PER_DAY: i64 = 86_400_000;

fn named(table: &[(&str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|entry| entry.0 == key).map(|entry| entry.1)
}

pub fn signature(attrs: Attrs<'_>) -> String {
    let label = named(&SIGNATURES, attrs.text("kind")).unwrap_or("Trường ký");
    attrs.shown("signer").map_or_else(|| label.to_owned(), |signer| format!("{label}: {signer}"))
}

fn merge_label(attrs: Attrs<'_>) -> String {
    let kind = attrs.text("kind");
    let label = named(&MERGES, kind).unwrap_or(kind);
    let options = Attrs(attrs.get("options"));
    let text = match kind {
        "if" | "skipif" | "nextif" => {
            let operator = options.text("op").to_lowercase();
            let value = if ["để trống", "có dữ liệu"].contains(&operator.as_str()) { String::new() } else { format!(" “{}”", options.text("value")) };
            format!("{label}: {} {operator}{value}", options.text("field"))
        }
        "fillin" => format!("{label}: {}", options.text("prompt")),
        _ => label.to_owned(),
    };
    format!("«{text}»")
}

fn piece(pattern: &str, now: i64) -> String {
    let stamp = iso(now);
    let number = |from: usize, to: usize| stamp[from..to].parse::<usize>().unwrap_or(1);
    match pattern {
        "yyyy" => stamp[..4].to_owned(),
        "MM" => stamp[5..7].to_owned(),
        "M" => number(5, 7).to_string(),
        "MMMM" => MONTHS[(number(5, 7) - 1) % MONTHS.len()].to_owned(),
        "dd" => stamp[8..10].to_owned(),
        "d" => number(8, 10).to_string(),
        "dddd" => WEEKDAYS[now.div_euclid(MS_PER_DAY).rem_euclid(WEEKDAYS.len() as i64) as usize].to_owned(),
        "HH" => stamp[11..13].to_owned(),
        "mm" => stamp[14..16].to_owned(),
        "ss" => stamp[17..19].to_owned(),
        other => other.to_owned(),
    }
}

fn date_text(pattern: &str, now: i64) -> String {
    let mut out = String::new();
    for (at, part) in pattern.split('\'').enumerate() {
        if at % 2 == 1 {
            out.push_str(part);
            continue;
        }
        let letters: Vec<char> = part.chars().collect();
        letters.chunk_by(|left, right| left == right).for_each(|same| out.push_str(&piece(&same.iter().collect::<String>(), now)));
    }
    out
}

impl Writer<'_> {
    pub fn shown_text(&self, node: &Value) -> String {
        let attrs = Attrs::of(node);
        match kind(node) {
            "citation" => self.citation(attrs.text("sourceId")),
            "mergeBlock" => merge_label(attrs),
            "videoEmbed" => format!("Video: {}", attrs.text("url")),
            "fileObject" => format!("[Tệp đính kèm: {}]", attrs.text("name")),
            _ => String::new(),
        }
    }

    pub fn cross_reference(&mut self, attrs: Attrs<'_>, look: Option<&Element>) -> Vec<Element> {
        let target = attrs.text("target");
        let said = |text: &str| run(look.cloned(), pieces(text, false));
        let Some(found) = self.outline.bookmarked(target) else { return vec![said(NOT_FOUND)] };
        if attrs.text("show") != "page" {
            return vec![said(if found.is_empty() { target } else { found })];
        }
        let page = field(&format!("PAGEREF {} \\h", bookmark_name(target)), "1", look);
        std::iter::once(said("trang ")).chain(super::build::stale(page)).collect()
    }

    pub fn doc_field(&mut self, attrs: Attrs<'_>, look: Option<&Element>) -> Vec<Element> {
        let properties = Attrs(self.page.get("properties"));
        let own = |name: &str, empty: &str| properties.shown(name).unwrap_or(empty).to_owned();
        let plain = self.title.rsplit_once('.').map_or(self.title, |(name, _)| name);
        let kind = attrs.text("kind");
        let (code, shown) = match kind {
            "page" => ("PAGE".to_owned(), "1".to_owned()),
            "numpages" => ("NUMPAGES".to_owned(), "1".to_owned()),
            "numwords" => ("NUMWORDS".to_owned(), self.words.to_string()),
            "filename" => ("FILENAME".to_owned(), self.title.to_owned()),
            "title" => ("TITLE".to_owned(), plain.to_owned()),
            "author" => ("AUTHOR".to_owned(), own("author", "Office 23")),
            "subject" => ("SUBJECT".to_owned(), own("subject", "[Chủ đề]")),
            "keywords" => ("KEYWORDS".to_owned(), own("keywords", "[Từ khoá]")),
            "company" => ("DOCPROPERTY Company".to_owned(), own("company", "[Đơn vị]")),
            _ => self.date_field(kind, attrs.text("format")),
        };
        field(&code, &shown, look)
    }

    fn date_field(&self, kind: &str, format: &str) -> (String, String) {
        let fallback = if kind == "time" { "HH:mm" } else { "dd/MM/yyyy" };
        let pattern = if format == "datetime" { DATE_TIME } else { named(&DATES, format).unwrap_or(fallback) };
        (format!("{} \\@ \"{pattern}\"", if kind == "time" { "TIME" } else { "DATE" }), date_text(pattern, self.now))
    }
}
