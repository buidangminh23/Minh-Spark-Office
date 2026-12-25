use crate::{Act, Popup};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Pick {
    Do(Act, &'static str),
    Open(Popup),
    Date,
    Today,
}

pub(super) struct QuickItem {
    pub label: &'static str,
    pub words: &'static str,
    pub pick: Pick,
}

pub(super) const INSERTS: [QuickItem; 20] = [
    QuickItem { label: "Tiêu đề 1", words: "heading tieu de h1", pick: Pick::Do(Act::BlockStyle, "h1") },
    QuickItem { label: "Tiêu đề 2", words: "heading tieu de h2", pick: Pick::Do(Act::BlockStyle, "h2") },
    QuickItem { label: "Tiêu đề 3", words: "heading tieu de h3", pick: Pick::Do(Act::BlockStyle, "h3") },
    QuickItem { label: "Danh sách dấu chấm", words: "bullet list danh sach", pick: Pick::Do(Act::Bullets, "") },
    QuickItem { label: "Danh sách đánh số", words: "number ordered danh so", pick: Pick::Do(Act::Numbers, "") },
    QuickItem { label: "Việc cần làm", words: "todo checklist task viec", pick: Pick::Do(Act::Checklist, "") },
    QuickItem { label: "Bảng 3×3", words: "table bang", pick: Pick::Do(Act::InsertTable, "3x3") },
    QuickItem { label: "Ảnh", words: "image anh hinh picture", pick: Pick::Do(Act::InsertImage, "") },
    QuickItem { label: "Biểu đồ", words: "chart bieu do", pick: Pick::Open(Popup::Charts) },
    QuickItem { label: "Trích dẫn", words: "quote trich dan", pick: Pick::Do(Act::Quote, "") },
    QuickItem { label: "Khối mã", words: "code ma", pick: Pick::Do(Act::BlockStyle, "code") },
    QuickItem { label: "Đường kẻ ngang", words: "divider hr duong ke line", pick: Pick::Do(Act::Rule, "") },
    QuickItem { label: "Mục lục", words: "toc muc luc", pick: Pick::Do(Act::DocAdd, r#"tableOfContents|{"levels":3,"showPages":true,"titleText":"Mục lục"}"#) },
    QuickItem { label: "Ngắt trang", words: "page break ngat trang", pick: Pick::Do(Act::PageBreak, "") },
    QuickItem { label: "Công thức toán", words: "math equation cong thuc toan latex sigma", pick: Pick::Do(Act::DocForm, "equation") },
    QuickItem { label: "Ngày hôm nay", words: "date ngay hom nay", pick: Pick::Date },
    QuickItem { label: "Hộp ghi chú (Note)", words: "callout note ghi chu chu y hop", pick: Pick::Do(Act::DocAdd, r#"content|[{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"bold"}],"text":"Lưu ý:"},{"type":"text","text":" Nhập nội dung ghi chú ở đây..."}]}]}]"#) },
    QuickItem { label: "Hộp cảnh báo (Warning)", words: "callout warning canh bao chu y", pick: Pick::Do(Act::DocAdd, r#"content|[{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"bold"}],"text":"Cảnh báo:"},{"type":"text","text":" Nhập nội dung cảnh báo quan trọng..."}]}]}]"#) },
    QuickItem { label: "Tiêu ngữ Nghị định 30 (Hành chính)", words: "decree nghi dinh 30 hanh chinh quoc hieu tieu ngu cong van hop dong", pick: Pick::Do(Act::DocAdd, concat!("content|", include_str!("decree30.json"))) },
    QuickItem { label: "Che thông tin mật (Redact)", words: "redact che thong tin mat bao mat giau", pick: Pick::Do(Act::DocAdd, r##"content|[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"textStyle","attrs":{"color":"#000000","backgroundColor":"#000000"}}],"text":"████████"}]}]"##) },
];
pub(super) const CHIPS: [QuickItem; 7] = [
    QuickItem { label: "Ngày hôm nay", words: "date ngay hom nay today", pick: Pick::Today },
    QuickItem { label: "Trạng thái: Bản nháp", words: "status draft ban nhap trang thai", pick: Pick::Do(Act::DocAdd, r#"smartChip|{"kind":"status","value":"Bản nháp","options":"Bản nháp|Đang làm|Chờ ký duyệt|Đã duyệt"}"#) },
    QuickItem { label: "Trạng thái: Đang làm", words: "status inprogress dang lam trang thai", pick: Pick::Do(Act::DocAdd, r#"smartChip|{"kind":"status","value":"Đang làm","options":"Bản nháp|Đang làm|Chờ ký duyệt|Đã duyệt"}"#) },
    QuickItem { label: "Trạng thái: Chờ ký duyệt", words: "status pending cho ky duyet trang thai", pick: Pick::Do(Act::DocAdd, r#"smartChip|{"kind":"status","value":"Chờ ký duyệt","options":"Bản nháp|Đang làm|Chờ ký duyệt|Đã duyệt"}"#) },
    QuickItem { label: "Trạng thái: Đã duyệt", words: "status approved da duyet xong ok trang thai", pick: Pick::Do(Act::DocAdd, r#"smartChip|{"kind":"status","value":"Đã duyệt","options":"Bản nháp|Đang làm|Chờ ký duyệt|Đã duyệt"}"#) },
    QuickItem { label: "Người…", words: "person contact signer nguoi ky dai dien", pick: Pick::Do(Act::DocForm, "chip-person") },
    QuickItem { label: "Địa điểm…", words: "place dia diem noi", pick: Pick::Do(Act::DocForm, "chip-place") },
];
