use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule, Title};
use crate::{Act, Popup, PopupRow};
use office_doc::{format_date, DATE_FORMATS};

pub(super) const CITATION_STYLES: [&str; 5] = ["apa", "ieee", "chicago", "mla", "vancouver"];
const MOST_SHOWN: usize = 60;
const SYMBOLS: [(&str, &str); 30] = [
    ("©", "Bản quyền"),
    ("®", "Đã đăng ký"),
    ("™", "Nhãn hiệu"),
    ("§", "Điều, mục"),
    ("¶", "Đoạn"),
    ("•", "Chấm tròn"),
    ("…", "Ba chấm"),
    ("–", "Gạch ngang ngắn"),
    ("—", "Gạch ngang dài"),
    ("«", "Ngoặc kép mở"),
    ("»", "Ngoặc kép đóng"),
    ("°", "Độ"),
    ("℃", "Độ C"),
    ("‰", "Phần nghìn"),
    ("±", "Cộng trừ"),
    ("×", "Nhân"),
    ("÷", "Chia"),
    ("≈", "Gần bằng"),
    ("≠", "Khác"),
    ("≤", "Nhỏ hơn hoặc bằng"),
    ("≥", "Lớn hơn hoặc bằng"),
    ("²", "Mũ hai"),
    ("³", "Mũ ba"),
    ("½", "Một phần hai"),
    ("Ø", "Đường kính"),
    ("Ω", "Ôm"),
    ("₫", "Đồng"),
    ("→", "Mũi tên phải"),
    ("✓", "Dấu tích"),
    ("☐", "Ô trống"),
];

const CONTENTS: &[Line] = &[
    Do("Mục lục tự động 1: 3 cấp tiêu đề", Act::DocAdd, r#"tableOfContents|{"levels":3,"showPages":true,"titleText":"Mục lục"}"#),
    Do("Mục lục tự động 2: 2 cấp tiêu đề", Act::DocAdd, r#"tableOfContents|{"levels":2,"showPages":true,"titleText":"MỤC LỤC"}"#),
    Do("Mục lục tuỳ chỉnh…", Act::DocForm, "contents"),
    Rule,
    Title("Đưa đoạn đang chọn vào mục lục"),
    Do("Cấp 1", Act::DocRefs, "level-1"),
    Do("Cấp 2", Act::DocRefs, "level-2"),
    Do("Cấp 3", Act::DocRefs, "level-3"),
    Do("Không hiện trong mục lục", Act::DocRefs, "level-none"),
    Rule,
    Do("Xoá mục lục", Act::DocRefs, "no-contents"),
];
const NOTES: &[Line] = &[
    Do("Chú thích cuối trang sau", Act::DocGo, "foot-next"),
    Do("Chú thích cuối trang trước", Act::DocGo, "foot-back"),
    Do("Chú thích cuối tài liệu sau", Act::DocGo, "end-next"),
    Do("Chú thích cuối tài liệu trước", Act::DocGo, "end-back"),
    Rule,
    Do("Kiểu số và cách đánh số…", Act::DocForm, "notes"),
    Do("Chuyển hết thành chú thích cuối tài liệu", Act::DocRefs, "notes-end"),
    Do("Chuyển hết thành chú thích cuối trang", Act::DocRefs, "notes-foot"),
    Do("Đổi hai loại cho nhau", Act::DocRefs, "notes-swap"),
];
const NEW_SOURCE: &[Line] = &[Do("Thêm nguồn mới…", Act::DocForm, "source")];
const SOURCES: &[Line] = &[
    Do("Tài liệu tham khảo", Act::DocAdd, r#"bibliography|{"titleText":"TÀI LIỆU THAM KHẢO"}"#),
    Do("Danh mục tham khảo", Act::DocAdd, r#"bibliography|{"titleText":"DANH MỤC THAM KHẢO"}"#),
    Do("Công trình được trích dẫn", Act::DocAdd, r#"bibliography|{"titleText":"CÔNG TRÌNH ĐƯỢC TRÍCH DẪN"}"#),
    Do("Mọi nguồn, kể cả chưa trích dẫn", Act::DocAdd, r#"bibliography|{"titleText":"THƯ MỤC","all":true}"#),
    Do("Chèn thư mục không có tiêu đề", Act::DocAdd, r#"bibliography|{"showTitle":false}"#),
    Title("Nguồn trong tài liệu"),
    Do("Thêm nguồn mới…", Act::DocForm, "source"),
    Do("Nhập từ tệp BibTeX, RIS…", Act::DocSource, "import"),
    Do("Xuất ra tệp BibTeX…", Act::DocSource, "export"),
];
const CAPTIONS: &[Line] = &[
    Do("Chèn nhãn…", Act::DocForm, "caption"),
    Do("Đánh lại số nhãn", Act::DocRefs, "captions"),
    Rule,
    Title("Chèn danh mục hình"),
    Do("Mọi nhãn", Act::DocAdd, "figureList|{}"),
    Do("Chỉ nhãn Hình", Act::DocAdd, r#"figureList|{"captionKind":"Hình","titleText":"DANH MỤC HÌNH"}"#),
    Do("Chỉ nhãn Bảng", Act::DocAdd, r#"figureList|{"captionKind":"Bảng","titleText":"DANH MỤC BẢNG"}"#),
];
const INDEXES: &[Line] = &[
    Do("Đánh dấu mục…", Act::DocForm, "index"),
    Do("Chèn chỉ mục", Act::DocAdd, "docIndex|{}"),
    Do("Chèn chỉ mục hai cột", Act::DocAdd, r#"docIndex|{"columns":2}"#),
    Rule,
    Title("Danh mục viện dẫn"),
    Do("Đánh dấu viện dẫn…", Act::DocForm, "authority"),
    Do("Chèn danh mục viện dẫn", Act::DocAdd, "authorityList|{}"),
];
const FIELDS: &[Line] = &[
    Rule,
    Title("Trường tự cập nhật"),
    Do("Ngày hôm nay", Act::DocAdd, r#"docField|{"kind":"date","format":"short"}"#),
    Do("Giờ hiện tại", Act::DocAdd, r#"docField|{"kind":"time","format":"time"}"#),
    Do("Số trang hiện tại", Act::DocAdd, r#"docField|{"kind":"page"}"#),
    Do("Tổng số trang", Act::DocAdd, r#"docField|{"kind":"numpages"}"#),
    Do("Tổng số từ", Act::DocAdd, r#"docField|{"kind":"numwords"}"#),
    Do("Tên tệp", Act::DocAdd, r#"docField|{"kind":"filename"}"#),
    Do("Tiêu đề tài liệu", Act::DocAdd, r#"docField|{"kind":"title"}"#),
    Do("Tác giả", Act::DocAdd, r#"docField|{"kind":"author"}"#),
    Do("Chủ đề", Act::DocAdd, r#"docField|{"kind":"subject"}"#),
    Do("Từ khoá", Act::DocAdd, r#"docField|{"kind":"keywords"}"#),
    Do("Đơn vị", Act::DocAdd, r#"docField|{"kind":"company"}"#),
];
const SIGNATURES: &[Line] = &[
    Do("Khối chữ ký: ngày, chức danh, họ tên…", Act::DocForm, "signature"),
    Do("Ký tay…", Act::DocForm, "hand-signature"),
    Rule,
    Title("Trường ký"),
    Do("Chữ ký", Act::DocAdd, r#"esignField|{"kind":"signature","signer":""}"#),
    Do("Chữ ký tắt", Act::DocAdd, r#"esignField|{"kind":"initials","signer":""}"#),
    Do("Họ và tên", Act::DocAdd, r#"esignField|{"kind":"name","signer":""}"#),
    Do("Ngày ký", Act::DocAdd, r#"esignField|{"kind":"date","signer":""}"#),
    Do("Nội dung khác", Act::DocAdd, r#"esignField|{"kind":"text","signer":""}"#),
];
const CHIPS: &[Line] = &[
    Do("Ngày…", Act::DocForm, "chip-date"),
    Do("Người…", Act::DocForm, "chip-person"),
    Do("Danh sách thả xuống…", Act::DocForm, "chip-status"),
    Do("Địa điểm…", Act::DocForm, "chip-place"),
    Do("Tệp…", Act::DocForm, "chip-file"),
];

impl App {
    fn date_rows(&self) -> Vec<PopupRow> {
        let now = chrono::Local::now();
        let ready = DATE_FORMATS.iter().map(|id| format_date(id, &now)).map(|text| choice(&text, Act::DocAdd, &format!("text|{text}"), false));
        ready.chain(self.doc_lines(FIELDS)).collect()
    }

    fn citation_rows(&self) -> Vec<PopupRow> {
        let known = self.sources().into_iter().take(MOST_SHOWN).map(|source| {
            let word = |key: &str| source[key].as_str().unwrap_or_default().to_owned();
            let label = format!("{} ({}). {}", word("authors"), word("year"), word("title"));
            choice(&label, Act::DocAdd, &format!("citation|{}", serde_json::json!({ "sourceId": word("id") })), false)
        });
        known.chain(self.doc_lines(NEW_SOURCE)).collect()
    }

    fn source_rows(&self) -> Vec<PopupRow> {
        let now = self.with_writing(|writing| writing.document.page().text("citationStyle")).flatten().unwrap_or_else(|| CITATION_STYLES[0].to_owned());
        let styles = CITATION_STYLES.iter().map(|style| choice(&style.to_uppercase(), Act::PageSetting, &format!("citationStyle={style}"), now == *style));
        [self.doc_lines(SOURCES), self.known_source_rows(MOST_SHOWN), self.doc_lines(&[Title("Kiểu trích dẫn")]), styles.collect()].concat()
    }

    pub(super) fn refs_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let lines = match popup {
            Popup::Dates => return self.date_rows(),
            Popup::Citations => return self.citation_rows(),
            Popup::Sources => return self.source_rows(),
            Popup::Symbols => return SYMBOLS.iter().map(|(symbol, name)| choice(&format!("{symbol}   {}", self.text.t(name)), Act::DocAdd, &format!("text|{symbol}"), false)).collect(),
            Popup::Contents => CONTENTS,
            Popup::Notes => NOTES,
            Popup::Captions => CAPTIONS,
            Popup::IndexMarks => INDEXES,
            Popup::Signatures => SIGNATURES,
            Popup::Chips => CHIPS,
            _ => return Vec::new(),
        };
        self.doc_lines(lines)
    }
}
