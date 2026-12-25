use crate::desk::parts::tints::{GREEN, BLUE, SKY, INDIGO, VIOLET, TEAL, DEEP_TEAL, AMBER, GOLD, ORANGE, RED, SLATE, INK};
use crate::desk::parts::{choice, compact, compact_opens, group, large, letters, opens, small, web};
use crate::desk::{Group, Item};
use crate::{Act, ItemKind, Popup};

const FILE: &[Group] = &[
    group("Khởi tạo & Nhập", &[web("Kho mẫu", "sparkles", GREEN), large("Tạo trắng", "file-spreadsheet", SKY, Act::Blank), web("Nhập tệp", "upload", INDIGO)]),
    group("Lưu trữ", &[large("Lưu ngay", "save", GREEN, Act::Save), web("Tạo mốc", "bookmark", AMBER), large("Lịch sử", "history", BLUE, Act::History)]),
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

pub(crate) const RIBBON: [&[Group]; 11] = [FILE, HOME, INSERT, DRAW, PAGE, FORMULAS, DATA, REVIEW, VIEW, AUTOMATE, HELP];
