use super::page::settings;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule, Title};
use crate::{Act, Popup, PopupRow};
use serde_json::{json, Value};

pub(super) const WATERMARKS: [&str; 8] = ["BẢN NHÁP", "MẬT", "TUYỆT MẬT", "LƯU HÀNH NỘI BỘ", "KHẨN", "MẪU", "CONFIDENTIAL", "DRAFT"];
pub(super) const NUMBER_PLACES: [(&str, &str); 6] = [
    ("Đầu trang, bên trái", "top-left"),
    ("Đầu trang, ở giữa", "top-center"),
    ("Đầu trang, bên phải", "top-right"),
    ("Chân trang, bên trái", "bottom-left"),
    ("Chân trang, ở giữa", "bottom-center"),
    ("Chân trang, bên phải", "bottom-right"),
];

const HEADERS: &[Line] = &[
    Do("Đầu và chân trang…", Act::PageForm, "header"),
    Do("Đầu và chân trang của trang 1…", Act::PageForm, "header-first"),
    Do("Đầu và chân trang của trang chẵn…", Act::PageForm, "header-even"),
    Rule,
    Do("Trang đầu khác", Act::PageSetting, "differentFirstPage=!"),
    Do("Trang chẵn lẻ khác nhau", Act::PageSetting, "differentOddEven=!"),
    Rule,
    Do("Xoá đầu và chân trang", Act::PageSetting, "header=;footer=;headerFirst=;footerFirst=;headerEven=;footerEven="),
];
const HEADER_LOOKS: [(&str, &str); 6] = [
    ("Tiêu đề bên trái", "{title}"),
    ("Tiêu đề căn giữa", "|{title}|"),
    ("Đơn vị, tiêu đề, ngày", "Tên đơn vị|{title}|{date}"),
    ("Tiêu đề và ngày", "{title}||{date}"),
    ("Đơn vị và quốc hiệu rút gọn", "Tên đơn vị||Độc lập - Tự do - Hạnh phúc"),
    ("Nhắc bản nháp", "||BẢN NHÁP"),
];
const FOOTER_LOOKS: [(&str, &str); 5] = [
    ("Tên tài liệu", "{title}"),
    ("Trang x / y ở giữa", "|Trang {page} / {pages}|"),
    ("Tên, ngày, số trang", "{title}|{date}|Trang {page}"),
    ("Lưu hành nội bộ", "Tài liệu lưu hành nội bộ||Trang {page}"),
    ("Địa chỉ, điện thoại", "Địa chỉ đơn vị||Điện thoại: "),
];
const NUMBERS: &[Line] = &[
    Rule,
    Do("Định dạng số trang…", Act::PageForm, "number"),
    Do("Bỏ số trang", Act::PageSetting, "pageNumbers=false"),
];
const MARKS: &[Line] = &[
    Rule,
    Do("Hình mờ tuỳ chỉnh…", Act::PageForm, "watermark"),
    Do("Xoá hình mờ", Act::PageSetting, "watermark=;watermarkOptions=null"),
    Title("Kiểu nền giấy"),
    Do("Không kẻ nền", Act::PageSetting, "background=none"),
    Do("Dòng kẻ hẹp", Act::PageSetting, "background=ruled-narrow"),
    Do("Dòng kẻ rộng", Act::PageSetting, "background=ruled-wide"),
    Do("Ô lưới nhỏ", Act::PageSetting, "background=grid-small"),
    Do("Ô lưới lớn", Act::PageSetting, "background=grid-large"),
    Do("Chấm", Act::PageSetting, "background=dots"),
];
const COLUMNS: &[Line] = &[
    Title("Cả tài liệu"),
    Do("Một cột", Act::PageSetting, "columns=1"),
    Do("Hai cột", Act::PageSetting, "columns=2"),
    Do("Ba cột", Act::PageSetting, "columns=3"),
    Do("Cột khác…", Act::PageForm, "columns"),
    Title("Chỉ đoạn đang chọn"),
    Do("Chia đoạn chọn thành 2 cột", Act::DocBox, "columns-2"),
    Do("Chia đoạn chọn thành 3 cột", Act::DocBox, "columns-3"),
    Do("Bỏ chia cột đoạn này", Act::DocBox, "columns-1"),
];
const BREAKS: &[Line] = &[
    Title("Ngắt trang"),
    Do("Trang: bắt đầu trang mới", Act::DocBreak, "page"),
    Do("Cột: chuyển chữ sang cột kế tiếp", Act::DocBreak, "column"),
    Do("Bao chữ: chữ tiếp theo nằm dưới ảnh đang bao", Act::DocBreak, "wrap"),
    Title("Ngắt phần"),
    Do("Trang kế tiếp", Act::DocBreak, "next"),
    Do("Liên tục", Act::DocBreak, "continuous"),
    Do("Trang chẵn", Act::DocBreak, "even"),
    Do("Trang lẻ", Act::DocBreak, "odd"),
];
const LINE_NUMBERS: &[Line] = &[
    Do("Không có", Act::PageSetting, "lineNumbers=false"),
    Do("Liên tục", Act::PageSetting, "lineNumbers=true;lineNumberMode=continuous"),
    Do("Đánh lại mỗi trang", Act::PageSetting, "lineNumbers=true;lineNumberMode=page"),
    Do("Đánh lại mỗi phần", Act::PageSetting, "lineNumbers=true;lineNumberMode=section"),
    Rule,
    Do("Bỏ số dòng ở đoạn hiện tại", Act::ParagraphSetting, "noLineNumbers=!"),
    Rule,
    Do("Tuỳ chọn số dòng…", Act::PageForm, "lines"),
];
const ALIGNS: &[Line] = &[
    Do("Trên", Act::PageSetting, "verticalAlign=top"),
    Do("Giữa", Act::PageSetting, "verticalAlign=center"),
    Do("Đều hai đầu", Act::PageSetting, "verticalAlign=justify"),
    Do("Dưới", Act::PageSetting, "verticalAlign=bottom"),
];
const EFFECTS: &[Line] = &[
    Do("Không hiệu ứng", Act::TextEffect, ""),
    Do("Bóng đổ", Act::TextEffect, "1px 1px 2px rgba(0,0,0,0.35)"),
    Do("Phát sáng xanh", Act::TextEffect, "0 0 4px #60a5fa, 0 0 8px #93c5fd"),
    Do("Phát sáng vàng", Act::TextEffect, "0 0 4px #f59e0b, 0 0 8px #fcd34d"),
    Do("Viền chữ", Act::TextEffect, "-1px -1px 0 #1f2430, 1px -1px 0 #1f2430, -1px 1px 0 #1f2430, 1px 1px 0 #1f2430"),
    Do("Chạm nổi", Act::TextEffect, "-1px -1px 0 rgba(255,255,255,0.9), 1px 1px 1px rgba(0,0,0,0.35)"),
];
const UNDERLINES: &[Line] = &[
    Do("Nét đơn", Act::UnderlineStyle, "solid"),
    Do("Nét đôi", Act::UnderlineStyle, "double"),
    Do("Chấm", Act::UnderlineStyle, "dotted"),
    Do("Gạch", Act::UnderlineStyle, "dashed"),
    Do("Lượn sóng", Act::UnderlineStyle, "wavy"),
    Rule,
    Do("Bỏ gạch chân", Act::UnderlineStyle, ""),
];
const DROP_CAPS: &[Line] = &[
    Do("Không dùng", Act::ParagraphSetting, "dropCap=false;dropCapMode=null;dropCapLines=null;dropCapGap=null"),
    Do("Trong đoạn", Act::ParagraphSetting, "dropCap=true;dropCapMode=dropped;dropCapLines=3"),
    Do("Trên lề", Act::ParagraphSetting, "dropCap=true;dropCapMode=margin;dropCapLines=3"),
    Rule,
    Do("Tuỳ chọn…", Act::DocForm, "drop-cap"),
];

fn is_plain(value: &Value) -> bool {
    [json!(null), json!(false), json!(""), json!(1), json!("none"), json!("top")].contains(value)
}

fn same(now: &Value, wanted: &Value) -> bool {
    now == wanted || (is_plain(now) && is_plain(wanted))
}

impl App {
    pub(super) fn is_set(&self, act: Act, value: &str) -> bool {
        let now = |key: &str| {
            let read = self.with_writing(|writing| if act == Act::ParagraphSetting { writing.document.paragraph_setting(key) } else { writing.document.page().json(key).unwrap_or_default() });
            read.unwrap_or_default()
        };
        settings(value, |_| json!(false)).iter().all(|(key, wanted)| if value.ends_with('!') { now(key) == json!(true) } else { same(&now(key), wanted) })
    }

    pub(super) fn setting_rows(&self, lines: &[Line]) -> Vec<PopupRow> {
        let mut rows = self.doc_lines(lines);
        for row in rows.iter_mut().filter(|row| matches!(row.act, Act::PageSetting | Act::ParagraphSetting) && !row.value.contains("=;")) {
            row.on = self.is_set(row.act, &row.value);
        }
        rows
    }

    fn number_rows(&self) -> Vec<PopupRow> {
        let places = NUMBER_PLACES.iter().map(|(label, id)| {
            let value = format!("pageNumbers=true;pageNumberPosition={id}");
            choice(&self.text.t(label), Act::PageSetting, &value, self.is_set(Act::PageSetting, &value))
        });
        places.chain(self.doc_lines(NUMBERS)).collect()
    }

    fn edge_rows(&self, title: &'static str, key: &str, looks: &[(&str, &str)]) -> Vec<PopupRow> {
        let row = |(label, words): &(&str, &str)| {
            let value = format!("{key}={}", self.text.t(words).replace('|', "\t"));
            choice(&self.text.t(label), Act::PageSetting, &value, self.is_set(Act::PageSetting, &value))
        };
        self.doc_lines(&[Rule, Title(title)]).into_iter().chain(looks.iter().map(row)).collect()
    }

    fn header_rows(&self) -> Vec<PopupRow> {
        let looks = [("Mẫu đầu trang", "header", &HEADER_LOOKS[..]), ("Mẫu chân trang", "footer", &FOOTER_LOOKS[..])];
        self.setting_rows(HEADERS).into_iter().chain(looks.into_iter().flat_map(|(title, key, looks)| self.edge_rows(title, key, looks))).collect()
    }

    fn watermark_rows(&self) -> Vec<PopupRow> {
        let now = self.with_writing(|writing| writing.document.page().text("watermark")).flatten().unwrap_or_default();
        WATERMARKS.iter().map(|text| choice(text, Act::Watermark, text, now == *text)).chain(self.setting_rows(MARKS)).collect()
    }

    pub(super) fn page_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let lines = match popup {
            Popup::PageNumber => return self.number_rows(),
            Popup::Watermark => return self.watermark_rows(),
            Popup::PageColor => return self.doc_lines(&[Do("Không màu (trắng)", Act::PageColor, "")]),
            Popup::PageHeaders => return self.header_rows(),
            Popup::PageColumns => COLUMNS,
            Popup::PageBreaks => BREAKS,
            Popup::LineNumbers => LINE_NUMBERS,
            Popup::PageAlign => ALIGNS,
            Popup::TextEffect => EFFECTS,
            Popup::UnderlineStyle => UNDERLINES,
            Popup::DropCap => DROP_CAPS,
            _ => return Vec::new(),
        };
        self.setting_rows(lines)
    }
}
