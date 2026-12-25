use crate::text::Translator;
use office_pdf::PdfError;

const UNIT: f64 = 1024.0;

pub(super) fn problem(text: &Translator, error: &PdfError) -> String {
    let plain = match error {
        PdfError::Locked => "Tệp PDF đang được mã hoá hoặc đặt mật khẩu nên chưa xử lý được.",
        PdfError::Unreadable => "Không đọc được cấu trúc tệp PDF này.",
        PdfError::NoRange => "Nhập ít nhất một trang hoặc dải trang, ví dụ 1-2, 3.",
        PdfError::NothingLeft => "Không thể xoá hết các trang. Tài liệu cần giữ lại ít nhất một trang.",
        PdfError::NoMargin => "Nhập ít nhất một lề cần cắt.",
        PdfError::BadImage => "Không đọc được ảnh này. Hãy chọn ảnh PNG, JPG hoặc WebP.",
        PdfError::BadRange { text: range, pages } => return text.fill("Dải trang \"{0}\" không hợp lệ (tệp có {1} trang).", &[range, &pages.to_string()]),
        PdfError::MarginTooWide(page) => return text.fill("Lề quá lớn: trang {0} sẽ không còn nội dung.", &[&page.to_string()]),
        PdfError::NoSuchPage(page) => return text.fill("Tệp PDF không có trang {0}.", &[&page.to_string()]),
        PdfError::NotPortable { .. } | PdfError::MergedFile { .. } | PdfError::Failed(_) => {
            eprintln!("pdf: {error}");
            "Không xử lý được tệp PDF này. Tài liệu vẫn giữ nguyên."
        }
    };
    text.t(plain)
}

pub(super) fn size_label(bytes: usize) -> String {
    let bytes = bytes as f64;
    if bytes < UNIT {
        format!("{bytes} B")
    } else if bytes < UNIT * UNIT {
        format!("{:.1} KB", bytes / UNIT)
    } else {
        format!("{:.1} MB", bytes / UNIT / UNIT)
    }
}
