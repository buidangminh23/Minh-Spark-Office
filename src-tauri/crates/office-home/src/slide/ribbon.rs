use crate::desk::parts::tints::{AMBER, BLUE, DEEP_TEAL, GOLD, GREEN, INDIGO, INK, ORANGE, RED, SKY, SLATE, TEAL, VIOLET};
use crate::desk::parts::{choice, compact, compact_opens, group, large, letters, opens, small, web};
use crate::desk::{Group, Item};
use crate::{Act, Popup};

const fn with(item: Item, value: &'static str) -> Item {
    Item { value, ..item }
}

const fn menu(hint: &'static str, icon: &'static str, tint: u32, popup: Popup) -> Item {
    Item { popup, ..small(hint, icon, tint, Act::None) }
}

const fn tool(label: &'static str, icon: &'static str, tint: u32, value: &'static str) -> Item {
    with(large(label, icon, tint, Act::SlideTool), value)
}

const NEW_SLIDE: Group = group("Trang chiếu", &[with(large("Trang mới", "file-plus", ORANGE, Act::NewSlide), "1"), opens("Bố cục ▾", "layout-template", BLUE, Popup::Layouts), opens("Đổi bố cục ▾", "replace", INDIGO, Popup::SlideRelayout), tool("Đặt lại", "rotate-ccw", TEAL, "reset-slide"), opens("Phần ▾", "bookmark", SLATE, Popup::SlideSections)]);
const PICTURE: Item = large("Hình ảnh", "image", GREEN, Act::InsertImage);
const TEXT_BOX: Item = large("Hộp chữ", "text-cursor-input", INDIGO, Act::InsertText);
const SHAPES: Item = opens("Hình dạng ▾", "shapes", ORANGE, Popup::Shapes);
const ARRANGE: Group = Group {
    title: "Sắp xếp",
    large: &[],
    upper: &[compact_opens("Căn ▾", "align-center-horizontal", INK, Popup::AlignObjects), small("Nhóm các đối tượng đang chọn (Ctrl+G)", "group", INK, Act::Group), small("Bỏ nhóm (Ctrl+Shift+G)", "ungroup", INK, Act::Ungroup)],
    lower: &[compact_opens("Lớp ▾", "layers", INK, Popup::Order), menu("Xoay và lật", "rotate-cw", INK, Popup::Rotation), small("Khoá hoặc mở khoá", "lock", INK, Act::Lock)],
    after: &[],
};
const PLACE: Group = group("Kích thước", &[large("Kích thước…", "move-diagonal", SLATE, Act::Placement)]);

const FILE: &[Group] = &[
    group("Khởi tạo & Nhập", &[opens("Kho mẫu ▾", "sparkles", ORANGE, Popup::SlideTemplates), large("Tạo trắng", "file-plus", SKY, Act::Blank), large("Nhập tệp", "upload", INDIGO, Act::ImportFile)]),
    group("Lưu trữ", &[large("Lưu ngay", "save", GREEN, Act::Save), large("Lịch sử", "history", BLUE, Act::History)]),
    group("Kết xuất đa định dạng", &[large("PowerPoint .pptx", "download", ORANGE, Act::ExportOffice), large("PDF", "file-text", RED, Act::ExportPdf), Item { value: "png", ..large("Ảnh .png", "image", VIOLET, Act::ExportFile) }, opens("Định dạng khác ▾", "file-code", TEAL, Popup::SlideExports), large("In", "printer", SLATE, Act::Print)]),
    group("Đóng", &[large("Đóng", "x", SLATE, Act::Close)]),
];

const HOME: &[Group] = &[
    Group {
        title: "Bộ nhớ tạm",
        large: &[large("Dán", "clipboard-paste", ORANGE, Act::Paste)],
        upper: &[small("Cắt (Ctrl+X)", "scissors", INK, Act::Cut), small("Sao chép (Ctrl+C)", "copy", INK, Act::Copy)],
        lower: &[small("Nhân bản (Ctrl+D)", "copy-plus", INK, Act::Duplicate), small("Sao chép định dạng (Ctrl+Shift+C)", "paintbrush", INK, Act::Painter)],
        after: &[],
    },
    NEW_SLIDE,
    Group {
        title: "Phông chữ",
        large: &[],
        upper: &[choice("Phông chữ", Popup::Font, 130.0), choice("Cỡ chữ", Popup::Size, 54.0), letters("A▲", "Tăng cỡ chữ", Act::Bigger, ""), letters("A▼", "Giảm cỡ chữ", Act::Smaller, ""), small("Xóa toàn bộ định dạng chữ", "eraser", RED, Act::ClearFormat)],
        lower: &[
            small("Đậm (Ctrl+B)", "bold", INK, Act::Bold),
            small("Nghiêng (Ctrl+I)", "italic", INK, Act::Italic),
            small("Gạch chân (Ctrl+U)", "underline", INK, Act::Underline),
            small("Gạch ngang chữ", "strikethrough", INK, Act::Strike),
            small("Chỉ số dưới", "subscript", INK, Act::Subscript),
            small("Chỉ số trên", "superscript", INK, Act::Superscript),
            menu("Giãn cách ký tự", "move-horizontal", INK, Popup::SlideSpacing),
            menu("Đổi chữ hoa/thường (Shift+F3)", "a-large-small", INK, Popup::SlideCase),
            menu("Màu chữ", "type", RED, Popup::Ink),
            menu("Tô sáng chữ", "highlighter", GOLD, Popup::Highlight),
            menu("Viền chữ", "square", BLUE, Popup::SlideTextOutline),
            menu("Phát sáng", "sparkles", AMBER, Popup::SlideGlow),
        ],
        after: &[],
    },
    Group {
        title: "Đoạn văn",
        large: &[],
        upper: &[
            small("Dấu đầu dòng", "list", INK, Act::Bullets),
            Item { popup: Popup::Bullets, ..small("Kiểu dấu đầu dòng", "chevron-down", INK, Act::None) },
            small("Đánh số", "list-ordered", INK, Act::Numbers),
            Item { popup: Popup::SlideNumbering, ..small("Kiểu đánh số", "chevron-down", INK, Act::None) },
            small("Bớt thụt lề", "list-indent-decrease", INK, Act::Outdent),
            small("Thêm thụt lề", "list-indent-increase", INK, Act::Indent),
            menu("Giãn dòng", "unfold-vertical", INK, Popup::LineHeight),
            menu("Hướng văn bản", "rotate-cw", INK, Popup::SlideDirection),
            menu("Chia cột văn bản", "columns-3", INK, Popup::SlideColumns),
            menu("Chuyển văn bản thành SmartArt", "workflow", VIOLET, Popup::SlideToSmart),
        ],
        lower: &[
            small("Căn trái", "text-align-start", INK, Act::Left),
            small("Căn giữa", "text-align-center", INK, Act::Center),
            small("Căn phải", "text-align-end", INK, Act::Right),
            small("Căn đều hai bên", "text-align-justify", INK, Act::Justify),
            small("Chữ sát mép trên", "arrow-up-to-line", INK, Act::Top),
            small("Chữ ở giữa theo chiều dọc", "minimize-2", INK, Act::Middle),
            small("Chữ sát mép dưới", "arrow-down-to-line", INK, Act::Bottom),
        ],
        after: &[],
    },
    group("Hình vẽ", &[SHAPES, TEXT_BOX, PICTURE]),
    ARRANGE,
    group("Chỉnh sửa", &[tool("Tìm kiếm", "search", BLUE, "find"), tool("Thay thế", "replace", VIOLET, "replace"), tool("Thay phông", "type", INDIGO, "swap-font"), tool("Ngăn chọn", "layers", TEAL, "objects"), large("Chọn hết", "mouse-pointer-click", SLATE, Act::SelectAll), large("Xoá", "trash-2", RED, Act::Delete)]),
];

const INSERT: &[Group] = &[
    NEW_SLIDE,
    group("Bảng & Hình", &[opens("Bảng ▾", "table", GREEN, Popup::SlideTable), PICTURE, tool("Album ảnh", "image-plus", TEAL, "album"), SHAPES, opens("Biểu tượng ▾", "sparkles", AMBER, Popup::SlideIcons)]),
    group("Biểu đồ & SmartArt", &[opens("Biểu đồ ▾", "chart-column", BLUE, Popup::SlideCharts), opens("SmartArt ▾", "workflow", VIOLET, Popup::SlideSmartArt)]),
    group("Văn bản", &[TEXT_BOX, tool("Đầu & chân trang", "panel-top", SLATE, "header-footer"), opens("WordArt ▾", "type", ORANGE, Popup::SlideWordArt), opens("Ngày & giờ ▾", "calendar", TEAL, Popup::SlideFields), tool("Số trang", "hash", SLATE, "number"), tool("Ký tên", "signature", INK, "signature")]),
    group("Khối nội dung", &[tool("Mã QR", "qr-code", SLATE, "qr"), tool("Khối code", "code-xml", BLUE, "code"), tool("Đếm ngược", "timer", ORANGE, "countdown"), tool("Bình chọn", "chart-no-axes-column", VIOLET, "poll"), tool("Thu phóng", "zoom-in", TEAL, "zoom-link"), tool("Đối tượng", "file", SLATE, "attach")]),
    group("Ký hiệu", &[tool("Công thức", "sigma", INDIGO, "formula"), opens("Ký hiệu ▾", "omega", DEEP_TEAL, Popup::SlideSymbols)]),
    group("Đa phương tiện", &[tool("Video", "video", RED, "video"), tool("Âm thanh", "volume-2", BLUE, "audio"), tool("Mô hình 3D", "box", VIOLET, "model")]),
    group("Liên kết", &[opens("Liên kết ▾", "link-2", SKY, Popup::SlideLinks), tool("Nhận xét", "message-square", GOLD, "comment:add")]),
    group("Dữ liệu", &[tool("Trộn thư", "mail", RED, "merge"), tool("Dữ liệu từ 23 Sheets", "table", GREEN, "sheet-link")]),
];

const DRAW: &[Group] = &[group("Công cụ vẽ", &[tool("Chọn", "mouse-pointer-click", SLATE, "pen:0"), tool("Bút vẽ", "pen", INK, "pen:1"), tool("Dạ quang", "highlighter", GOLD, "pen:2"), tool("Tẩy nét", "eraser", RED, "pen:3"), opens("Màu và cỡ nét ▾", "palette", ORANGE, Popup::SlidePen)]), group("Hình vẽ", &[SHAPES])];

const DESIGN: &[Group] = &[
    group("Bộ chủ đề", &[opens("Đổi chủ đề ▾", "palette", ORANGE, Popup::SlideThemes), opens("Biến thể ▾", "swatch-book", VIOLET, Popup::SlideVariants), opens("Bộ màu ▾", "paintbrush", RED, Popup::SlidePalettes), opens("Bộ phông ▾", "type", BLUE, Popup::SlideFonts)]),
    group("Tuỳ biến", &[opens("Màu nền ▾", "paint-bucket", AMBER, Popup::Background), opens("Kích cỡ trang chiếu ▾", "proportions", SLATE, Popup::SlideSize), opens("Định dạng nền ▾", "sliders-horizontal", TEAL, Popup::SlideBackdrop), opens("Hình mờ ▾", "stamp", INDIGO, Popup::SlideWatermark)]),
    group("Gợi ý", &[tool("Ý tưởng thiết kế", "sparkles", INDIGO, "ideas")]),
];

const TRANSITIONS: &[Group] = &[
    group("Chuyển tiếp tới trang chiếu này", &[opens("Chọn hiệu ứng ▾", "sparkles", ORANGE, Popup::SlideTransition), opens("Hướng và thời gian ▾", "sliders-horizontal", BLUE, Popup::SlideWays), opens("Âm thanh ▾", "volume-2", TEAL, Popup::SlideSounds), tool("Áp dụng tất cả", "copy-check", SLATE, "passing-spread")]),
    group("Xem trước", &[tool("Xem trước", "play", GREEN, "passing-play")]),
];

const ANIMATIONS: &[Group] = &[
    group("Hoạt hình đối tượng", &[opens("Thêm hoạt hình ▾", "sparkles", ORANGE, Popup::SlideAnimation), tool("Ngăn hoạt hình", "list-video", VIOLET, "effect-pane"), opens("Định thời gian ▾", "sliders-horizontal", BLUE, Popup::SlideAnimations), tool("Sao chép", "paintbrush", AMBER, "animation-brush")]),
    group("Xem trước", &[tool("Xem trước", "play", GREEN, "effect-play")]),
];

const SHOW: &[Group] = &[
    group("Bắt đầu trình chiếu", &[large("Từ đầu (F5)", "play", ORANGE, Act::Present), large("Từ trang này", "tv", BLUE, Act::PresentHere), tool("Chế độ diễn giả", "users", VIOLET, "presenter")]),
    group("Thiết lập", &[large("Ẩn trang chiếu", "eye-off", SLATE, Act::HideSlide), opens("Bài chiếu tuỳ biến ▾", "list-filter", TEAL, Popup::SlideShows), opens("Thiết lập trình chiếu ▾", "sliders-horizontal", SLATE, Popup::SlideSetup), tool("Diễn tập thời gian", "timer", AMBER, "rehearse")]),
];

const RECORD: &[Group] = &[group("Ghi", &[web("Ghi bài thuyết trình", "circle", RED), web("Camera", "camera", BLUE), web("Quay màn hình", "tv", VIOLET)]), group("Xuất", &[web("Xuất video", "download", ORANGE), with(large("Lưu dạng trình chiếu", "tv", TEAL, Act::ExportFile), "ppsx")])];

const REVIEW: &[Group] = &[
    group("Soát lỗi", &[tool("Chính tả", "square-check", GREEN, "spelling"), web("Dịch", "languages", BLUE), tool("Trợ năng", "accessibility", TEAL, "access")]),
    group("Ghi chú", &[large("Ghi chú diễn giả", "sticky-note", AMBER, Act::Notes), tool("Nhận xét", "message-square", GOLD, "comments")]),
    group("In ấn", &[large("In (Ctrl+P)", "printer", SLATE, Act::Print), tool("So sánh", "columns-3", VIOLET, "compare")]),
];

const VIEW: &[Group] = &[
    group("Dạng xem", &[large("Bộ sắp xếp", "layout-grid", ORANGE, Act::Sorter), large("Ghi chú", "sticky-note", AMBER, Act::Notes), large("Toàn màn hình", "maximize-2", BLUE, Act::FullScreen)]),
    group("Dạng xem khác", &[tool("Dàn ý", "list", GREEN, "outline"), tool("Trang ghi chú", "file-text", GOLD, "notes-page"), tool("Dạng xem Đọc", "scan-text", SLATE, "reading")]),
    group("Dạng xem cái", &[tool("Bản cái phát tay", "layout-template", INDIGO, "handout-master"), tool("Bản cái ghi chú", "book-open", TEAL, "notes-master")]),
    group("Màu/Thang xám", &[opens("Màu/Thang xám ▾", "blend", SLATE, Popup::SlideTone)]),
    Group {
        title: "Thu phóng",
        large: &[large("Vừa khung", "maximize", SLATE, Act::FitWidth), large("100%", "search", SLATE, Act::ZoomReset)],
        upper: &[small("Thu nhỏ (Ctrl+-)", "zoom-out", INK, Act::ZoomOut), choice("Mức thu phóng", Popup::Zoom, 96.0), small("Phóng to (Ctrl+=)", "zoom-in", INK, Act::ZoomIn)],
        lower: &[],
        after: &[],
    },
    group("Hiển thị", &[tool("Thước kẻ", "pencil-ruler", SLATE, "guide:ruler"), tool("Đường lưới", "grid-3x3", TEAL, "guide:grid"), tool("Trang chủ mẫu", "layers", VIOLET, "master")]),
];

pub(crate) const RIBBON: [&[Group]; 11] = [FILE, HOME, INSERT, DRAW, DESIGN, TRANSITIONS, ANIMATIONS, SHOW, RECORD, REVIEW, VIEW];

const OUTLINE: Group = Group {
    title: "Viền",
    large: &[opens("Màu viền ▾", "square", BLUE, Popup::Outline)],
    upper: &[compact_opens("Độ dày ▾", "separator-horizontal", INK, Popup::OutlineWidth)],
    lower: &[compact_opens("Kiểu nét ▾", "rows-3", INK, Popup::OutlineStyle)],
    after: &[],
};
const EFFECTS: Group = Group {
    title: "Hiệu ứng",
    large: &[large("Đổ bóng", "square-stack", SLATE, Act::Shadow)],
    upper: &[compact_opens("Độ đậm ▾", "droplets", INK, Popup::Opacity)],
    lower: &[compact_opens("Bo góc ▾", "square-round-corner", INK, Popup::Radius)],
    after: &[],
};
const TURN: Group = Group { title: "Xoay & Lật", large: &[], upper: &[compact("Lật ngang", "triangles-centerline-dashed-horizontal", INK, Act::FlipAcross)], lower: &[compact("Lật dọc", "triangles-centerline-dashed-vertical", INK, Act::FlipDown)], after: &[] };

const ON_SHAPE: &[Group] = &[
    group("Chèn hình", &[SHAPES, opens("Đổi hình ▾", "replace", VIOLET, Popup::ShapeKind), opens("Hợp nhất hình ▾", "group", TEAL, Popup::SlideMerge)]),
    group("Kiểu hình dạng", &[opens("Màu tô ▾", "paint-bucket", ORANGE, Popup::Fill), opens("Tô chuyển màu ▾", "blend", TEAL, Popup::SlideGradient)]),
    OUTLINE,
    EFFECTS,
    ARRANGE,
    TURN,
    PLACE,
];
const ON_IMAGE: &[Group] = &[group("Điều chỉnh", &[opens("Độ sáng, màu sắc ▾", "sliders-horizontal", AMBER, Popup::SlidePicture), opens("Cắt hình ▾", "crop", GREEN, Popup::SlideCrop), tool("Đổi hình", "replace", VIOLET, "picture-source"), tool("Xoá nền", "eraser", RED, "clear-backdrop"), tool("Nén ảnh", "fold-vertical", SLATE, "compress")]), OUTLINE, EFFECTS, ARRANGE, TURN, PLACE];
const ON_TABLE: &[Group] = &[group("Kiểu bảng", &[opens("Kiểu bảng ▾", "table-properties", GREEN, Popup::SlideTableStyle), opens("Màu nền ô ▾", "paint-bucket", ORANGE, Popup::Fill)]), group("Hàng & Cột", &[opens("Sửa hàng và cột ▾", "rows-3", BLUE, Popup::SlideRows)]), ARRANGE, PLACE];

const ON_CHART: &[Group] = &[group("Dữ liệu", &[tool("Sửa dữ liệu", "table", GREEN, "chart-data"), tool("Lấy từ 23 Sheets", "file-spreadsheet", TEAL, "sheet-link"), opens("Đổi loại ▾", "chart-column", BLUE, Popup::SlideChartKind)]), ARRANGE, PLACE];
const ON_SMART: &[Group] = &[group("Nội dung", &[tool("Sửa các mục", "list", GREEN, "smart-items"), opens("Đổi bố cục ▾", "workflow", VIOLET, Popup::SlideSmartKind)]), ARRANGE, PLACE];
const ON_OTHER: &[Group] = &[group("Nội dung", &[tool("Sửa nội dung", "file-pen", GREEN, "card-edit")]), group("Kiểu", &[opens("Màu tô ▾", "paint-bucket", ORANGE, Popup::Fill), opens("Màu viền ▾", "square", BLUE, Popup::Outline)]), EFFECTS, ARRANGE, TURN, PLACE];

pub(crate) const CONTEXTS: &[(&str, &[Group])] = &[("Định dạng Hình dạng", ON_SHAPE), ("Định dạng Hình ảnh", ON_IMAGE), ("Thiết kế Bảng", ON_TABLE), ("Thiết kế Biểu đồ", ON_CHART), ("Thiết kế SmartArt", ON_SMART), ("Định dạng Đối tượng", ON_OTHER)];
