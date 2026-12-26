use super::show::color;
use super::style::{FONT_SIZES, PRESETS, TABLES};
use crate::app::App;
use crate::desk::menus::{choice, Line, Menu, COLORS};
use crate::{Act, Popup, PopupRow};
use Line::{Do, Rule, Title};

pub(crate) const FONTS: [&str; 8] = ["Arial", "Segoe UI", "Calibri", "Times New Roman", "Tahoma", "Verdana", "Roboto", "Courier New"];
const TAB_COLORS: usize = 10;
const FIRST_BRIGHT: usize = 9;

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
    Do("Gỡ Liên kết Hyperlink", Act::Unlink, ""),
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
const ON_LINK: &[Line] = &[Rule, Do("Mở liên kết", Act::Link, ""), Do("Gỡ Liên kết Hyperlink", Act::Unlink, "")];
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

impl App {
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
                let is_linked = other == Popup::OnCell && self.with_book(|book| book.document.link_at(&book.view.sheet, book.view.picked.active.0, book.view.picked.active.1).is_some()) == Some(true);
                let more = if is_linked { ON_LINK } else { &[] };
                lines_of(other).iter().chain(more).map(|line| self.line_row(line, &range)).collect()
            }
        }
    }

    pub(crate) fn sheet_menu(&self, popup: Popup) -> Menu {
        let range = self.sheets().get_range();
        let titled = |title: &str| self.text.fill(title, &[&range]);
        let colors = match popup {
            Popup::Fill => Some((titled("Màu nền ô ({0})"), Act::Fill, &COLORS[..])),
            Popup::Ink => Some((titled("Màu chữ ({0})"), Act::Ink, &COLORS[..])),
            Popup::TabColor | Popup::OnTab => Some((titled("Màu đánh dấu Tab Sheet"), Act::TabColor, &COLORS[FIRST_BRIGHT..][..TAB_COLORS])),
            _ => None,
        };
        Menu { rows: self.choices(popup), colors }
    }
}
