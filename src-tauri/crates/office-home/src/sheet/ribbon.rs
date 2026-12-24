use crate::app::App;
use crate::{Act, ItemKind, Popup, RibbonGroup, RibbonItem};
use slint::{Color, Image, ModelRc, VecModel};

const GREEN: u32 = 0x10_7c41;
const BLUE: u32 = 0x25_63eb;
const SKY: u32 = 0x02_84c7;
const INDIGO: u32 = 0x4f_46e5;
const VIOLET: u32 = 0x7c_3aed;
const TEAL: u32 = 0x0d_9488;
const DEEP_TEAL: u32 = 0x0f_766e;
const AMBER: u32 = 0xd9_7706;
const GOLD: u32 = 0xca_8a04;
const ORANGE: u32 = 0xea_580c;
const RED: u32 = 0xdc_2626;
const SLATE: u32 = 0x47_5569;
const INK: u32 = 0x37_4151;

macro_rules! icons {
    ($($name:literal),* $(,)?) => {
        fn icon_bytes(name: &str) -> Option<&'static [u8]> {
            match name {
                $($name => Some(include_bytes!(concat!("../../ui/icons/", $name, ".svg"))),)*
                _ => None,
            }
        }
    };
}

icons!(
    "accessibility", "arrow-down-to-line", "arrow-down-up", "arrow-up-down", "arrow-up-to-line", "bold", "bookmark", "bot", "calculator", "chart-column", "chart-no-axes-column", "chevron-down", "chevron-left", "chevron-right", "chevron-up", "circle",
    "circle-question-mark", "clipboard-paste", "code-xml", "columns-3", "copy", "copy-check", "corner-down-right", "corner-up-right", "crosshair", "dollar-sign", "download", "eraser", "eye", "eye-off", "file-check", "file-code", "file-json",
    "file-spreadsheet", "file-text", "fold-vertical", "funnel", "grid-3x3", "group", "history", "image", "italic", "layers", "link-2", "list-filter", "list-video", "lock", "maximize-2", "message-square", "minimize-2", "mouse-pointer-click", "omega",
    "paintbrush", "palette", "pencil-ruler", "percent", "plus", "printer", "rotate-cw", "rows-3", "save", "scissors", "search", "separator-horizontal", "shapes", "sigma", "sliders-horizontal", "snowflake", "sparkles", "split", "square-check", "stamp",
    "sticky-note", "strikethrough", "table", "table-properties", "text-align-center", "text-align-end", "text-align-start", "text-cursor-input", "text-wrap", "trash-2", "trending-up", "tv", "type", "underline", "unfold-vertical", "ungroup", "upload",
    "zap", "zoom-in", "zoom-out",
);

struct Item {
    kind: ItemKind,
    label: &'static str,
    hint: &'static str,
    icon: &'static str,
    tint: u32,
    act: Act,
    value: &'static str,
    popup: Popup,
    width: f32,
}

struct Group {
    title: &'static str,
    large: &'static [Item],
    upper: &'static [Item],
    lower: &'static [Item],
    after: &'static [Item],
}

const fn item(kind: ItemKind, label: &'static str, icon: &'static str, tint: u32) -> Item {
    Item { kind, label, hint: "", icon, tint, act: Act::Full, value: "", popup: Popup::None, width: 0.0 }
}

const fn web(label: &'static str, icon: &'static str, tint: u32) -> Item {
    item(ItemKind::Large, label, icon, tint)
}

const fn large(label: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { act, ..web(label, icon, tint) }
}

const fn opens(label: &'static str, icon: &'static str, tint: u32, popup: Popup) -> Item {
    Item { popup, ..web(label, icon, tint) }
}

const fn small(hint: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { hint, act, ..item(ItemKind::Small, "", icon, tint) }
}

const fn letters(label: &'static str, hint: &'static str, act: Act, value: &'static str) -> Item {
    Item { hint, act, value, ..item(ItemKind::Small, label, "", INK) }
}

const fn compact(label: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { act, ..item(ItemKind::Compact, label, icon, tint) }
}

const fn compact_opens(label: &'static str, icon: &'static str, tint: u32, popup: Popup) -> Item {
    Item { popup, ..item(ItemKind::Compact, label, icon, tint) }
}

const fn choice(hint: &'static str, popup: Popup, width: f32) -> Item {
    Item { hint, popup, width, ..item(ItemKind::Choice, "", "", INK) }
}

const fn group(title: &'static str, large: &'static [Item]) -> Group {
    Group { title, large, upper: &[], lower: &[], after: &[] }
}

const FILE: &[Group] = &[
    group("Khởi tạo & Nhập", &[web("Kho mẫu", "sparkles", GREEN), large("Tạo trắng", "file-spreadsheet", SKY, Act::Blank), web("Nhập tệp", "upload", INDIGO)]),
    group("Lưu trữ", &[large("Lưu ngay", "save", GREEN, Act::Save), web("Tạo mốc", "bookmark", AMBER), web("Lịch sử", "history", BLUE)]),
    group(
        "Kết xuất đa định dạng",
        &[
            web("Excel .xlsx", "download", GREEN),
            web("Excel .xlsm", "download", VIOLET),
            large("Xuất .csv", "file-text", TEAL, Act::ExportCsv),
            web("Xuất .tsv", "file-text", SLATE),
            web("Xuất .json", "file-json", VIOLET),
            web("Ảnh .png", "image", ORANGE),
            web("In & PDF", "printer", RED),
        ],
    ),
    group("Tuỳ chọn", &[web("Tuỳ chọn", "sliders-horizontal", SLATE)]),
];

const HOME: &[Group] = &[
    Group {
        title: "Clipboard",
        large: &[opens("Dán ▾", "clipboard-paste", GREEN, Popup::Paste)],
        upper: &[small("Cắt (Ctrl+X)", "scissors", INK, Act::Cut), small("Sao chép (Ctrl+C)", "copy", INK, Act::Copy)],
        lower: &[compact("Chổi", "paintbrush", INK, Act::Painter)],
        after: &[],
    },
    Group {
        title: "Phông chữ",
        large: &[],
        upper: &[choice("Phông chữ", Popup::Font, 118.0), choice("Cỡ chữ", Popup::Size, 50.0), letters("A▲", "Tăng cỡ chữ", Act::Bigger, ""), letters("A▼", "Giảm cỡ chữ", Act::Smaller, "")],
        lower: &[
            small("Đậm (Ctrl+B)", "bold", INK, Act::Bold),
            small("Nghiêng (Ctrl+I)", "italic", INK, Act::Italic),
            small("Gạch chân (Ctrl+U)", "underline", INK, Act::Underline),
            small("Gạch ngang (Ctrl+5)", "strikethrough", INK, Act::Strike),
            Item { popup: Popup::Borders, ..small("Kẻ khung viền", "grid-3x3", INK, Act::None) },
            Item { popup: Popup::Fill, ..small("Màu nền ô", "palette", AMBER, Act::None) },
            Item { popup: Popup::Ink, ..small("Màu chữ", "type", RED, Act::None) },
        ],
        after: &[],
    },
    Group {
        title: "Căn chỉnh",
        large: &[],
        upper: &[
            small("Căn trên", "arrow-up-to-line", INK, Act::Top),
            small("Căn giữa theo chiều dọc", "minimize-2", INK, Act::Middle),
            small("Căn dưới", "arrow-down-to-line", INK, Act::Bottom),
            small("Xoay chữ 45°", "rotate-cw", INK, Act::Full),
            compact("Xuống dòng", "text-wrap", INK, Act::Wrap),
        ],
        lower: &[
            small("Căn trái", "text-align-start", INK, Act::Left),
            small("Căn giữa", "text-align-center", INK, Act::Center),
            small("Căn phải", "text-align-end", INK, Act::Right),
            compact("Gộp ô", "", INK, Act::Merge),
            Item { popup: Popup::Merge, ..letters("▾", "Gộp & Tách ô", Act::None, "") },
        ],
        after: &[],
    },
    Group {
        title: "Định dạng số",
        large: &[],
        upper: &[choice("Định dạng số", Popup::Number, 146.0)],
        lower: &[
            Item { value: "#,##0 \"₫\"", ..small("Tiền tệ VNĐ (₫)", "dollar-sign", INK, Act::Number) },
            Item { value: "0.0%", ..small("Phần trăm (0.0%)", "percent", INK, Act::Number) },
            letters("000", "Phân cách hàng nghìn", Act::Number, "#,##0"),
            letters(".00", "Thêm chữ số thập phân", Act::MoreDecimals, ""),
            letters(".0", "Bớt chữ số thập phân", Act::FewerDecimals, ""),
        ],
        after: &[],
    },
    Group {
        title: "Kiểu bảng",
        large: &[],
        upper: &[compact("Định dạng ĐK", "sparkles", RED, Act::Full)],
        lower: &[compact_opens("Kẻ Bảng màu ▾", "table", GREEN, Popup::Table)],
        after: &[opens("Kiểu ô ▾", "palette", BLUE, Popup::Style)],
    },
    Group {
        title: "Dòng & Cột",
        large: &[],
        upper: &[compact_opens("Chèn ▾", "plus", GREEN, Popup::Insert)],
        lower: &[compact_opens("Xoá ▾", "trash-2", RED, Popup::Delete)],
        after: &[opens("Cỡ ô ▾", "columns-3", SKY, Popup::Cells)],
    },
    Group {
        title: "Biên tập",
        large: &[Item { kind: ItemKind::Sum, ..opens("Tổng ▾", "", GREEN, Popup::Total) }],
        upper: &[compact_opens("Điền ▾", "arrow-down-to-line", INK, Popup::Filling), compact("Sắp xếp", "arrow-up-down", INK, Act::SortUp)],
        lower: &[
            compact("Lọc", "funnel", INK, Act::Full),
            compact("Tìm", "search", INK, Act::Find),
            small("Đi tới ô đặc biệt", "crosshair", INDIGO, Act::Full),
            Item { popup: Popup::Clear, ..small("Xoá nội dung / định dạng", "eraser", RED, Act::None) },
        ],
        after: &[],
    },
    group("Trí tuệ AI", &[web("23 AI", "bot", VIOLET)]),
];

const INSERT: &[Group] = &[
    group("Bảng tổng hợp", &[web("PivotTable", "table", GREEN), opens("Bảng dữ liệu", "grid-3x3", SKY, Popup::Table), web("Slicer lọc", "sliders-horizontal", VIOLET)]),
    group("Minh hoạ", &[web("Chèn ảnh", "image", BLUE), web("Hình dạng", "shapes", TEAL), web("Hộp văn bản", "text-cursor-input", SLATE), web("Ký hiệu", "omega", VIOLET)]),
    group("Biểu đồ", &[web("Biểu đồ", "chart-column", GREEN)]),
    group("Thanh dữ liệu", &[web("Thanh DataBar", "sparkles", VIOLET)]),
    group("Tương tác & Liên kết", &[web("Checkbox", "square-check", GREEN), web("Liên kết", "link-2", SKY), web("Ghi chú ô", "sticky-note", GOLD), web("Thảo luận", "message-square", INDIGO)]),
];

const DRAW: &[Group] = &[group(
    "Tô sáng ô",
    &[
        Item { value: "#fef08a", ..large("Bút dạ Vàng", "paintbrush", GOLD, Act::Fill) },
        Item { value: "#bbf7d0", ..large("Bút dạ Xanh", "paintbrush", GREEN, Act::Fill) },
        Item { value: "#fecaca", ..large("Bút dạ Đỏ", "paintbrush", RED, Act::Fill) },
        Item { value: "#bae6fd", ..large("Bút dạ Lam", "paintbrush", SKY, Act::Fill) },
        large("Tẩy nền tô", "eraser", SLATE, Act::Fill),
    ],
)];

const PAGE: &[Group] = &[
    group("Chủ đề Bảng tính", &[opens("Bảng màu ▾", "palette", VIOLET, Popup::Table)]),
    group(
        "Khổ giấy & Vùng in",
        &[
            web("Thiết lập in", "printer", GREEN),
            web("Hướng giấy", "rows-3", SKY),
            web("Đặt vùng in", "square-check", GREEN),
            web("Xoá vùng in", "eraser", SLATE),
            web("Hình mờ", "stamp", VIOLET),
            web("Ngắt trang", "separator-horizontal", VIOLET),
            web("Xoá ngắt trang", "eraser", RED),
        ],
    ),
    group("Hiển thị Sheet", &[large("Lưới ô", "eye", GREEN, Act::Gridlines), opens("Màu Tab Sheet", "palette", VIOLET, Popup::TabColor)]),
];

const FORMULAS: &[Group] = &[
    group("Thư viện hàm", &[web("Thư viện (fx)", "code-xml", GREEN), Item { kind: ItemKind::Sum, ..opens("AutoSum ▾", "", GREEN, Popup::Total) }]),
    group("Định danh", &[web("Tên vùng", "bookmark", BLUE)]),
    group("Kiểm toán công thức", &[web("Vết tiền đề", "corner-down-right", BLUE), web("Vết phụ thuộc", "corner-up-right", GREEN), web("Hiện công thức", "file-code", AMBER), web("Giám sát ô", "tv", DEEP_TEAL)]),
];

const DATA: &[Group] = &[
    group("Nguồn dữ liệu", &[web("Nhập CSV/XLSX", "upload", GREEN), web("Gộp dữ liệu", "layers", BLUE)]),
    group(
        "Sắp xếp & Lọc",
        &[
            large("Tăng A→Z", "arrow-up-down", GREEN, Act::SortUp),
            large("Giảm Z→A", "arrow-up-down", SKY, Act::SortDown),
            web("Bộ lọc", "list-filter", AMBER),
            web("Sắp xếp tuỳ chỉnh", "arrow-down-up", INDIGO),
            web("Lọc nâng cao", "funnel", TEAL),
        ],
    ),
    group(
        "Làm sạch & Ràng buộc",
        &[web("Flash Fill", "zap", GOLD), web("Tách cột", "split", SKY), web("Khử trùng", "copy-check", RED), web("Kiểm tra DL", "square-check", GREEN), web("Dọn TRIM", "eraser", VIOLET), web("Ép kiểu Số", "calculator", DEEP_TEAL)],
    ),
    group("Phân tích What-If", &[web("Goal Seek", "trending-up", INDIGO), web("Bảng What-If", "table-properties", SKY), web("PivotTable", "table", GREEN)]),
    group("Phân tích dữ liệu", &[web("Tổng phụ", "sigma", GREEN), web("Thống kê mô tả", "chart-no-axes-column", AMBER)]),
    group("Dàn ý (Outline)", &[web("Nhóm", "group", GREEN), web("Bỏ nhóm", "ungroup", SLATE), web("Thu gọn", "fold-vertical", SKY), web("Mở rộng", "unfold-vertical", SKY)]),
];

const REVIEW: &[Group] = &[
    group("Kiểm tra chất lượng", &[web("Soát lỗi bằng AI", "file-check", GREEN), web("Thống kê Sheet", "chart-column", BLUE), web("Trợ năng", "accessibility", TEAL)]),
    group("Bình luận & Giải trình", &[web("Bình luận", "message-square", INDIGO), web("Ghi chú ô", "sticky-note", GOLD), web("Xoá ghi chú", "eraser", RED)]),
    group("Bảo vệ dữ liệu", &[web("Bảo vệ Sheet", "lock", DEEP_TEAL)]),
];

const VIEW: &[Group] = &[
    group(
        "Hiển thị cửa sổ",
        &[
            large("Đường lưới", "eye", GREEN, Act::Gridlines),
            large("Thanh fx", "code-xml", SKY, Act::FormulaBar),
            large("Thanh đáy", "table", SLATE, Act::StatusBar),
            web("Giám sát ô", "tv", DEEP_TEAL),
            large("Toàn màn hình", "maximize-2", VIOLET, Act::FullScreen),
        ],
    ),
    group("Cố định dòng/cột", &[opens("Cố định ▾", "snowflake", SKY, Popup::Freeze), Item { value: "0,0", ..large("Bỏ cố định", "snowflake", SLATE, Act::Unfreeze) }]),
    Group {
        title: "Trang tính",
        large: &[large("Ẩn Sheet", "eye-off", SLATE, Act::HideSheet), large("Hiện Sheet ẩn", "eye", GREEN, Act::ShowSheet)],
        upper: &[compact("Chuyển trái", "chevron-left", INK, Act::SheetLeft)],
        lower: &[compact("Chuyển phải", "chevron-right", INK, Act::SheetRight)],
        after: &[],
    },
    group("Thu phóng", &[large("Thu nhỏ", "zoom-out", SLATE, Act::ZoomOut), large("100%", "search", GREEN, Act::ZoomReset), large("Phóng to", "zoom-in", BLUE, Act::ZoomIn)]),
];

const AUTOMATE: &[Group] = &[
    group("Tự động hoá AI", &[web("Trợ lý Công thức", "bot", INDIGO)]),
    group("Macro & nút bấm", &[web("Ghi macro", "circle", RED), web("Macro", "list-video", GREEN), web("Visual Basic", "code-xml", VIOLET), web("Chèn nút", "mouse-pointer-click", BLUE), web("Chế độ thiết kế", "pencil-ruler", AMBER)]),
];

const HELP: &[Group] = &[group(
    "Trợ giúp & Đào tạo",
    &[web("Phím tắt nhanh", "circle-question-mark", GREEN), web("54 Hàm mẫu", "code-xml", BLUE), web("Hỏi 23 AI", "bot", VIOLET), web("6 Mẫu chuẩn", "sparkles", AMBER)],
)];

const TABS: [&[Group]; 11] = [FILE, HOME, INSERT, DRAW, PAGE, FORMULAS, DATA, REVIEW, VIEW, AUTOMATE, HELP];

impl App {
    fn icon(&self, name: &'static str) -> Image {
        let load = || icon_bytes(name).and_then(|bytes| Image::load_from_svg_data(bytes).ok()).unwrap_or_default();
        self.desk.icons.borrow_mut().entry(name).or_insert_with(load).clone()
    }

    fn ribbon_items(&self, items: &[Item]) -> ModelRc<RibbonItem> {
        let shown = |item: &Item| RibbonItem {
            kind: item.kind,
            label: self.text.t(item.label).into(),
            hint: self.text.t(item.hint).into(),
            icon: self.icon(item.icon),
            tint: Color::from_argb_encoded(0xff00_0000 | item.tint),
            act: item.act,
            value: item.value.into(),
            popup: item.popup,
            width: item.width,
        };
        ModelRc::new(VecModel::from(items.iter().map(shown).collect::<Vec<_>>()))
    }

    pub(super) fn show_ribbon(&self, tab: i32) {
        let tab = usize::try_from(tab).unwrap_or_default().min(TABS.len() - 1);
        let shown = |group: &Group| RibbonGroup {
            title: self.text.t(group.title).into(),
            large: self.ribbon_items(group.large),
            upper: self.ribbon_items(group.upper),
            lower: self.ribbon_items(group.lower),
            after: self.ribbon_items(group.after),
        };
        let sheets = self.sheets();
        sheets.set_ribbon(tab as i32);
        sheets.set_groups(ModelRc::new(VecModel::from(TABS[tab].iter().map(shown).collect::<Vec<_>>())));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_button_has_its_icon() {
        let items = TABS.iter().flat_map(|groups| groups.iter()).flat_map(|group| [group.large, group.upper, group.lower, group.after]).flatten();
        let missing: Vec<_> = items.filter(|item| !item.icon.is_empty() && icon_bytes(item.icon).is_none()).map(|item| item.icon).collect();
        assert!(missing.is_empty(), "{missing:?}");
    }
}
