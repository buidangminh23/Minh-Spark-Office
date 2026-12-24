use super::show::color;
use super::style::{FONT_SIZES, PRESETS, TABLES};
use crate::app::App;
use crate::{Act, Popup, PopupRow, Swatch};
use slint::{ComponentHandle, Model};

pub(super) const FONTS: [&str; 8] = ["Arial", "Segoe UI", "Calibri", "Times New Roman", "Tahoma", "Verdana", "Roboto", "Courier New"];
const TAB_COLORS: usize = 10;
const SHEET_ROW: f32 = 30.0;

const COLORS: [&str; 40] = [
    "#000000", "#1e293b", "#334155", "#64748b", "#94a3b8", "#cbd5e1", "#e2e8f0", "#f8fafc", "#ffffff", "#dc2626", "#ea580c", "#d97706", "#ca8a04", "#16a34a", "#107c41", "#0d9488", "#0284c7", "#2563eb", "#4f46e5", "#7c3aed", "#db2777",
    "#fee2e2", "#ffedd5", "#fef3c7", "#fef9c3", "#dcfce7", "#d1fae5", "#ccfbf1", "#e0f2fe", "#dbeafe", "#e0e7ff", "#ede9fe", "#fce7f3", "#991b1b", "#9a3412", "#166534", "#065f46", "#1e40af", "#3730a3", "#5b21b6",
];

const NUMBERS: [(&str, &str); 8] = [
    ("Mặc định (General)", "General"),
    ("Số nguyên (1,234)", "#,##0"),
    ("Số thập phân (1,234.56)", "#,##0.00"),
    ("Tiền tệ VNĐ (₫)", "#,##0 \"₫\""),
    ("Tiền tệ USD ($)", "$#,##0.00"),
    ("Phần trăm (0.0%)", "0.0%"),
    ("Ngày (dd/mm/yyyy)", "dd/mm/yyyy"),
    ("Văn bản thuần (@)", "@"),
];

enum Line {
    Title(&'static str),
    Rule,
    Do(&'static str, Act, &'static str),
}

use Line::{Do, Rule, Title};

const PASTE: &[Line] = &[
    Title("Tuỳ chọn Dán (Paste Special)"),
    Do("Dán đầy đủ (Công thức + Định dạng)", Act::Paste, ""),
    Do("Chỉ dán Giá trị (Values Only)", Act::PasteValues, ""),
    Do("Chỉ dán Định dạng ô (Formatting)", Act::PasteFormats, ""),
    Rule,
    Do("Chỉ dán Công thức (Formulas)", Act::Full, ""),
    Do("Đảo chiều Dòng ↔ Cột (Transpose)", Act::Full, ""),
];
const BORDERS: &[Line] = &[
    Title("Kẻ khung viền ({0})"),
    Do("Tất cả viền ô (All Borders)", Act::Border, "all"),
    Do("Viền bao ngoài mảnh (Outside)", Act::Border, "outside"),
    Do("Viền bao ngoài đậm (Thick Box)", Act::Border, "thick"),
    Do("Kẻ viền dưới (Bottom Border)", Act::Border, "bottom"),
    Do("Kế toán: Trên mảnh + Dưới đúp", Act::Border, "accounting"),
    Do("Viền nét đứt (Dashed Grid)", Act::Border, "dashed"),
    Rule,
    Do("Xoá mọi viền ô (No Border)", Act::Border, "none"),
];
const MERGE: &[Line] = &[
    Title("Gộp & Tách ô"),
    Do("Gộp & Căn giữa (Merge & Center)", Act::Merge, ""),
    Do("Gộp theo từng dòng ngang (Merge Across)", Act::MergeAcross, ""),
    Do("Gộp theo chiều dọc (Merge Vertically)", Act::MergeDown, ""),
    Rule,
    Do("Tách toàn bộ ô gộp (Unmerge Cells)", Act::Unmerge, ""),
];
const INSERT: &[Line] = &[
    Title("Chèn Dòng / Cột / Sheet"),
    Do("Chèn 1 dòng lên phía trên", Act::RowsAbove, ""),
    Do("Chèn 1 dòng xuống bên dưới", Act::RowsBelow, ""),
    Do("Chèn 1 cột sang bên trái", Act::ColumnsLeft, ""),
    Do("Chèn 1 cột sang bên phải", Act::ColumnsRight, ""),
    Rule,
    Do("Chèn ô & đẩy xuống dưới", Act::Full, ""),
    Do("Chèn ô & đẩy sang phải", Act::Full, ""),
    Rule,
    Do("Thêm Trang tính (Sheet) mới", Act::AddSheet, ""),
    Do("Nhân bản Sheet hiện tại", Act::DuplicateSheet, ""),
];
const DELETE: &[Line] = &[
    Title("Xoá Dòng / Cột / Sheet"),
    Do("Xoá dòng đang chọn", Act::DeleteRows, ""),
    Do("Xoá cột đang chọn", Act::DeleteColumns, ""),
    Rule,
    Do("Xoá ô & dồn lên trên", Act::Full, ""),
    Do("Xoá ô & dồn sang trái", Act::Full, ""),
    Rule,
    Do("Xoá Sheet hiện tại", Act::DeleteSheet, ""),
];
const CELLS: &[Line] = &[
    Title("Kích thước & Ẩn/Hiện Ô"),
    Do("Định dạng ô… (Ctrl + 1)", Act::Full, ""),
    Do("Chiều cao dòng (Row Height)…", Act::RowHeight, ""),
    Do("Độ rộng cột (Column Width)…", Act::ColumnWidth, ""),
    Do("Tự động căn vừa cột (AutoFit)", Act::AutoFit, ""),
    Do("Đặt góc xoay chữ về ngang (0°)", Act::Full, ""),
    Rule,
    Do("Ẩn dòng đang chọn", Act::HideRows, ""),
    Do("Hiện lại dòng bị ẩn lân cận", Act::ShowRows, ""),
    Do("Ẩn cột đang chọn", Act::HideColumns, ""),
    Do("Hiện lại cột bị ẩn lân cận", Act::ShowColumns, ""),
    Rule,
    Do("Đổi tên Sheet…", Act::RenameSheet, ""),
    Do("Ẩn Sheet này", Act::HideSheet, ""),
    Do("Hiện mọi Sheet đang ẩn", Act::ShowSheet, ""),
    Do("Chuyển Sheet sang trái", Act::SheetLeft, ""),
    Do("Chuyển Sheet sang phải", Act::SheetRight, ""),
];
const TOTAL: &[Line] = &[
    Title("Hàm tổng hợp tự động"),
    Do("∑ Tổng cộng (SUM)", Act::Total, "SUM"),
    Do("Trung bình cộng (AVERAGE)", Act::Total, "AVERAGE"),
    Do("Đếm số lượng ô số (COUNT)", Act::Total, "COUNT"),
    Do("Giá trị lớn nhất (MAX)", Act::Total, "MAX"),
    Do("Giá trị nhỏ nhất (MIN)", Act::Total, "MIN"),
    Rule,
    Do("Mở Thư viện hàm (fx)…", Act::Full, ""),
];
const FILLING: &[Line] = &[
    Title("Sao chép & Đánh chuỗi tự động"),
    Do("Điền xuống dưới (Fill Down)", Act::FillDown, ""),
    Do("Điền sang phải (Fill Right)", Act::FillRight, ""),
    Do("Đánh chuỗi cấp số cộng (Series 1, 2, 3…)", Act::Series, ""),
];
const CLEAR: &[Line] = &[
    Title("Xoá vùng chọn ({0})"),
    Do("Xoá tất cả (Nội dung + Định dạng)", Act::ClearAll, ""),
    Do("Chỉ xoá Nội dung / Công thức (Delete)", Act::ClearContent, ""),
    Do("Chỉ xoá Định dạng (Giữ nguyên số liệu)", Act::ClearFormats, ""),
    Rule,
    Do("Xoá Ghi chú ô (Cell Notes)", Act::Full, ""),
    Do("Gỡ Liên kết Hyperlink", Act::Full, ""),
];
const FREEZE: &[Line] = &[
    Title("Cố định khung cuộn (Freeze Panes)"),
    Do("Cố định dòng đầu tiên (Row 1)", Act::Freeze, "1,0"),
    Do("Cố định 2 dòng tiêu đề đầu (Rows 1–2)", Act::Freeze, "2,0"),
    Do("Cố định cột đầu tiên (Column A)", Act::Freeze, "0,1"),
    Do("Cố định tại vị trí con trỏ", Act::Freeze, "here"),
    Rule,
    Do("Gỡ bỏ cố định dòng/cột", Act::Freeze, "0,0"),
];
const ON_CELL: &[Line] = &[
    Do("Cắt", Act::Cut, ""),
    Do("Sao chép", Act::Copy, ""),
    Do("Dán", Act::Paste, ""),
    Do("Chỉ dán Giá trị (Values Only)", Act::PasteValues, ""),
    Rule,
    Do("Chèn dòng phía trên", Act::RowsAbove, ""),
    Do("Chèn cột bên trái", Act::ColumnsLeft, ""),
    Do("Xoá dòng đang chọn", Act::DeleteRows, ""),
    Do("Xoá cột đang chọn", Act::DeleteColumns, ""),
    Rule,
    Do("Xoá nội dung", Act::ClearContent, ""),
    Do("Sắp xếp tăng dần (A → Z)", Act::SortUp, ""),
    Do("Sắp xếp giảm dần (Z → A)", Act::SortDown, ""),
    Rule,
    Do("Định dạng ô… (Ctrl + 1)", Act::Full, ""),
    Do("Ghi chú ô", Act::Full, ""),
];
const ON_ROW: &[Line] = &[
    Do("Cắt", Act::Cut, ""),
    Do("Sao chép", Act::Copy, ""),
    Do("Dán", Act::Paste, ""),
    Rule,
    Do("Chèn dòng phía trên", Act::RowsAbove, ""),
    Do("Chèn dòng bên dưới", Act::RowsBelow, ""),
    Do("Xoá dòng đang chọn", Act::DeleteRows, ""),
    Do("Xoá nội dung", Act::ClearContent, ""),
    Rule,
    Do("Chiều cao dòng (Row Height)…", Act::RowHeight, ""),
    Do("Ẩn dòng đang chọn", Act::HideRows, ""),
    Do("Hiện lại dòng bị ẩn lân cận", Act::ShowRows, ""),
];
const ON_COLUMN: &[Line] = &[
    Do("Cắt", Act::Cut, ""),
    Do("Sao chép", Act::Copy, ""),
    Do("Dán", Act::Paste, ""),
    Rule,
    Do("Chèn cột bên trái", Act::ColumnsLeft, ""),
    Do("Chèn cột bên phải", Act::ColumnsRight, ""),
    Do("Xoá cột đang chọn", Act::DeleteColumns, ""),
    Do("Xoá nội dung", Act::ClearContent, ""),
    Rule,
    Do("Độ rộng cột (Column Width)…", Act::ColumnWidth, ""),
    Do("Tự động căn vừa cột (AutoFit)", Act::AutoFit, ""),
    Do("Ẩn cột đang chọn", Act::HideColumns, ""),
    Do("Hiện lại cột bị ẩn lân cận", Act::ShowColumns, ""),
];
const ON_TAB: &[Line] = &[
    Do("Đổi tên Sheet…", Act::RenameSheet, ""),
    Do("Nhân bản Sheet hiện tại", Act::DuplicateSheet, ""),
    Do("Ẩn Sheet này", Act::HideSheet, ""),
    Do("Hiện mọi Sheet đang ẩn", Act::ShowSheet, ""),
    Do("Chuyển Sheet sang trái", Act::SheetLeft, ""),
    Do("Chuyển Sheet sang phải", Act::SheetRight, ""),
    Rule,
    Do("Bỏ màu đánh dấu Tab", Act::TabColor, ""),
    Do("Xoá Sheet hiện tại", Act::DeleteSheet, ""),
];

pub(super) fn number_label(pattern: &str) -> &str {
    NUMBERS.iter().find(|(_, known)| *known == pattern).map_or(pattern, |(label, _)| label)
}

fn lines_of(popup: Popup) -> &'static [Line] {
    match popup {
        Popup::Paste => PASTE,
        Popup::Borders => BORDERS,
        Popup::Merge => MERGE,
        Popup::Insert => INSERT,
        Popup::Delete => DELETE,
        Popup::Cells => CELLS,
        Popup::Total => TOTAL,
        Popup::Filling => FILLING,
        Popup::Clear => CLEAR,
        Popup::Freeze => FREEZE,
        Popup::OnCell => ON_CELL,
        Popup::OnRow => ON_ROW,
        Popup::OnColumn => ON_COLUMN,
        Popup::OnTab => ON_TAB,
        Popup::Fill => &[Do("Không màu nền (Mặc định)", Act::Fill, "")],
        Popup::Ink => &[Do("Màu chữ tự động (#0F172A)", Act::Ink, "")],
        Popup::TabColor => &[Do("Bỏ màu đánh dấu Tab", Act::TabColor, "")],
        _ => &[],
    }
}

fn choice(label: &str, act: Act, value: &str, on: bool) -> PopupRow {
    PopupRow { label: label.into(), act, value: value.into(), on, ..PopupRow::default() }
}

impl App {
    fn line_row(&self, line: &Line, range: &str) -> PopupRow {
        match line {
            Title(text) => PopupRow { title: true, label: self.text.fill(text, &[range]).into(), ..PopupRow::default() },
            Rule => PopupRow { line: true, ..PopupRow::default() },
            Do(label, act, value) => choice(&self.text.t(label), *act, value, false),
        }
    }

    fn choices(&self, popup: Popup) -> Vec<PopupRow> {
        let tools = self.editor().get_tools();
        match popup {
            Popup::Font => FONTS.iter().map(|name| choice(name, Act::Font, name, tools.font == *name)).collect(),
            Popup::Size => FONT_SIZES.iter().map(|size| choice(size, Act::Size, size, tools.size == *size)).collect(),
            Popup::Number => NUMBERS.iter().map(|(label, pattern)| choice(&self.text.t(label), Act::Number, pattern, tools.number == *label)).collect(),
            Popup::Style => PRESETS.iter().zip(0..).map(|(preset, index)| PopupRow { back: color(preset.back), ink: color(preset.ink), strong: preset.bold, ..choice(&self.text.t(preset.name), Act::Style, &index.to_string(), false) }).collect(),
            Popup::Table => TABLES.iter().zip(0..).map(|(look, index)| PopupRow { back: color(look.head), ink: color("#ffffff"), strong: true, ..choice(look.name, Act::Table, &index.to_string(), false) }).collect(),
            Popup::Zoom => self.zoom_rows(),
            Popup::Sheets => {
                let rows = |book: &mut super::Book| book.document.sheets().map(|sheet| choice(&if sheet.hidden { format!("{} ({})", sheet.name, self.text.t("đang ẩn")) } else { sheet.name.to_string() }, Act::PickSheet, &sheet.id, sheet.id == book.view.sheet)).collect();
                self.with_book(rows).unwrap_or_default()
            }
            other => {
                let range = self.sheets().get_range();
                lines_of(other).iter().map(|line| self.line_row(line, &range)).collect()
            }
        }
    }

    pub(super) fn fill_popup(&self, popup: Popup) {
        let sheets = self.sheets();
        let editor = self.editor();
        let (title, act, count) = match popup {
            Popup::Fill => ("Màu nền ô ({0})", Act::Fill, COLORS.len()),
            Popup::Ink => ("Màu chữ ({0})", Act::Ink, COLORS.len()),
            Popup::TabColor | Popup::OnTab => ("Màu đánh dấu Tab Sheet", Act::TabColor, TAB_COLORS),
            _ => ("", Act::None, 0),
        };
        let shown = if act == Act::TabColor { &COLORS[COLORS.len() / 4 - 1..][..count] } else { &COLORS[..count] };
        self.desk.swatches.set_vec(shown.iter().map(|value| Swatch { value: (*value).into(), color: color(value) }).collect::<Vec<_>>());
        self.desk.rows.set_vec(self.choices(popup));
        editor.set_popup_title(self.text.fill(title, &[&sheets.get_range()]).into());
        editor.set_swatch_act(act);
        editor.set_tip("".into());
        editor.set_popup(popup);
    }

    pub(crate) fn show_popup(&self, popup: Popup, x: f32, y: f32) {
        if popup != Popup::Total || !self.is_typing() {
            self.commit_entry();
        }
        self.fill_popup(popup);
        let editor = self.editor();
        let window = self.home.window();
        let bottom = window.size().to_logical(window.scale_factor()).height;
        let height = self.desk.rows.row_count() as f32 * SHEET_ROW;
        editor.set_popup_x(x);
        editor.set_popup_y(if popup == Popup::Sheets { (bottom - height - SHEET_ROW * 2.0).min(y) } else { y });
    }
}
