use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::Title;
use crate::{Act, Popup, PopupRow};

const AWAY: (f32, f32) = (320.0, 214.0);
const SHORTCUTS: [(&str, &str); 37] = [
    ("Ctrl+S", "Lưu ngay"),
    ("Ctrl+Z / Ctrl+Y", "Hoàn tác / Làm lại"),
    ("Ctrl+F", "Tìm"),
    ("Ctrl+H", "Tìm và thay thế"),
    ("Ctrl+P", "In / Lưu PDF"),
    ("Ctrl+B / I / U", "Đậm / Nghiêng / Gạch chân"),
    ("Ctrl+Shift+X", "Gạch ngang"),
    ("Ctrl+, / Ctrl+.", "Chỉ số dưới / Chỉ số trên"),
    ("Ctrl+] / Ctrl+[", "Tăng / giảm cỡ chữ"),
    ("Ctrl+\\", "Xoá định dạng"),
    ("Shift+F3", "Đổi hoa thường"),
    ("Ctrl+Shift+C", "Chổi định dạng"),
    ("Ctrl+Shift+V", "Dán chỉ lấy chữ"),
    ("Ctrl+L / E / R / J", "Căn trái / giữa / phải / đều"),
    ("Ctrl+Alt+0", "Đoạn văn thường"),
    ("Ctrl+Alt+1 / 2 / 3", "Đề mục 1 / 2 / 3"),
    ("Ctrl+Shift+7 / 8 / 9", "Danh sách đánh số / dấu chấm / việc cần làm"),
    ("Tab / Shift+Tab", "Xuống / lên một cấp danh sách"),
    ("Ctrl+Enter", "Ngắt trang"),
    ("Ctrl+K", "Chèn liên kết"),
    ("Ctrl+Alt+M", "Bình luận mới"),
    ("Ctrl+Alt+F", "Chú thích cuối trang"),
    ("Ctrl+Alt+D", "Chú thích cuối bài"),
    ("Ctrl+Shift+E", "Bật/tắt theo dõi thay đổi"),
    ("Ctrl+A", "Chọn hết"),
    ("Ctrl+Alt+O", "Dàn ý"),
    ("Ctrl+Alt+N", "Bản nháp"),
    ("Ctrl+Alt+P", "Bố cục in"),
    ("Ctrl+= / Ctrl+-", "Phóng to / thu nhỏ"),
    ("Ctrl+Home / End", "Về đầu / cuối tài liệu"),
    ("Ctrl+← / →", "Nhảy từng từ"),
    ("Ctrl+Backspace", "Xoá từ phía trước"),
    ("/", "Menu chèn nhanh ở đầu dòng"),
    ("@", "Thẻ thông minh"),
    ("Chuột phải", "Menu ngữ cảnh"),
    ("Esc", "Thoát chế độ đọc / đóng hộp thoại"),
    ("Ctrl+/", "Danh sách phím tắt"),
];

impl App {
    pub(super) fn show_shortcuts(&self) {
        self.show_popup(Popup::DocShortcuts, AWAY.0, AWAY.1);
    }

    pub(super) fn shortcut_rows(&self) -> Vec<PopupRow> {
        let rows = SHORTCUTS.iter().map(|(keys, label)| choice(&format!("{}:  {}", self.text.t(keys), self.text.t(label)), Act::None, "", false));
        self.doc_lines(&[Title("Phím tắt")]).into_iter().chain(rows).collect()
    }
}
