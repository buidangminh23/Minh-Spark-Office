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

const PICTURE: Item = large("Ảnh", "image", GREEN, Act::InsertImage);
const TABLE: Item = opens("Bảng ▾", "table", BLUE, Popup::InsertTable);
const LINK: Item = large("Liên kết", "link-2", SKY, Act::Link);

const FILE: &[Group] = &[
    group("Khởi tạo & Nhập", &[opens("Kho mẫu ▾", "sparkles", ORANGE, Popup::DocTemplates), large("Tạo trắng", "file-plus", SKY, Act::Blank), large("Nhập tệp", "upload", INDIGO, Act::ImportFile)]),
    group("Lưu trữ", &[large("Lưu ngay", "save", GREEN, Act::Save), large("Lịch sử", "history", BLUE, Act::History), with(large("Thuộc tính", "info", SLATE, Act::DocForm), "properties")]),
    group("Kết xuất đa định dạng", &[large("Word .docx", "download", BLUE, Act::ExportOffice), large("PDF", "file-text", RED, Act::ExportPdf), opens("Định dạng khác ▾", "file-code", VIOLET, Popup::Exports), large("In", "printer", SLATE, Act::Print)]),
    group("Đóng", &[large("Đóng", "x", SLATE, Act::Close)]),
];

const FONT: Group = Group {
    title: "Phông chữ",
    large: &[],
    upper: &[choice("Phông chữ", Popup::Font, 130.0), choice("Cỡ chữ", Popup::Size, 54.0), letters("A▲", "Tăng cỡ chữ", Act::Bigger, ""), letters("A▼", "Giảm cỡ chữ", Act::Smaller, ""), menu("Đổi kiểu chữ hoa/thường (Shift+F3)", "a-large-small", INK, Popup::DocCase), small("Xoá định dạng (Ctrl+\\)", "eraser", INK, Act::ClearFormat)],
    lower: &[
        small("Đậm (Ctrl+B)", "bold", INK, Act::Bold),
        small("Nghiêng (Ctrl+I)", "italic", INK, Act::Italic),
        small("Gạch chân (Ctrl+U)", "underline", INK, Act::Underline),
        small("Gạch ngang (Ctrl+Shift+X)", "strikethrough", INK, Act::Strike),
        small("Chỉ số dưới (Ctrl+,)", "subscript", INK, Act::Subscript),
        small("Chỉ số trên (Ctrl+.)", "superscript", INK, Act::Superscript),
        menu("Màu chữ", "type", RED, Popup::Ink),
        menu("Tô sáng chữ", "highlighter", GOLD, Popup::Highlight),
        menu("Tô nền đoạn chọn", "paint-bucket", AMBER, Popup::DocShade),
        menu("Kiểu gạch chân", "chevron-down", INK, Popup::UnderlineStyle),
        menu("Hiệu ứng chữ", "sparkles", VIOLET, Popup::TextEffect),
    ],
    after: &[],
};

const PARAGRAPH: Group = Group {
    title: "Đoạn văn",
    large: &[],
    upper: &[
        small("Dấu đầu dòng", "list", INK, Act::Bullets),
        menu("Kiểu dấu đầu dòng", "chevron-down", INK, Popup::Bullets),
        small("Đánh số", "list-ordered", INK, Act::Numbers),
        menu("Kiểu đánh số", "chevron-down", INK, Popup::Numbers),
        menu("Danh sách nhiều cấp", "layers", INK, Popup::DocLevels),
        small("Danh sách việc cần làm", "list-checks", INK, Act::Checklist),
        small("Bớt thụt lề", "list-indent-decrease", INK, Act::Outdent),
        small("Thêm thụt lề", "list-indent-increase", INK, Act::Indent),
        small("Trích dẫn", "quote", INK, Act::Quote),
    ],
    lower: &[
        small("Căn trái", "text-align-start", INK, Act::Left),
        small("Căn giữa", "text-align-center", INK, Act::Center),
        small("Căn phải", "text-align-end", INK, Act::Right),
        small("Căn đều hai bên", "text-align-justify", INK, Act::Justify),
        menu("Giãn dòng và đoạn", "unfold-vertical", INK, Popup::LineHeight),
        menu("Viền đoạn văn", "square", INK, Popup::DocBorders),
        with(small("Sắp xếp A→Z", "arrow-down-up", INK, Act::DocText), "sort"),
        small("Hiện ký hiệu định dạng", "corner-down-right", INK, Act::DocSigns),
    ],
    after: &[],
};

const STYLES: Group = Group {
    title: "Kiểu",
    large: &[],
    upper: &[choice("Kiểu đoạn văn", Popup::BlockStyle, 120.0), menu("Quản lý kiểu", "swatch-book", VIOLET, Popup::DocStyles)],
    lower: &[
        with(letters("H1", "Đề mục 1 (Ctrl+Alt+1)", Act::BlockStyle, ""), "h1"),
        with(letters("H2", "Đề mục 2 (Ctrl+Alt+2)", Act::BlockStyle, ""), "h2"),
        with(letters("H3", "Đề mục 3 (Ctrl+Alt+3)", Act::BlockStyle, ""), "h3"),
        with(letters("¶", "Nội dung (Ctrl+Alt+0)", Act::BlockStyle, ""), "normal"),
    ],
    after: &[],
};

const HOME: &[Group] = &[
    Group {
        title: "Bộ nhớ tạm",
        large: &[large("Dán", "clipboard-paste", BLUE, Act::Paste)],
        upper: &[small("Cắt (Ctrl+X)", "scissors", INK, Act::Cut), small("Sao chép (Ctrl+C)", "copy", INK, Act::Copy)],
        lower: &[small("Chổi định dạng (Ctrl+Shift+C)", "paintbrush", INK, Act::Painter), menu("Cách dán", "chevron-down", INK, Popup::Paste)],
        after: &[],
    },
    FONT,
    PARAGRAPH,
    STYLES,
    group("Chỉnh sửa", &[large("Tìm và thay", "search", BLUE, Act::Find), large("Chọn hết", "mouse-pointer-click", SLATE, Act::SelectAll)]),
    group("Giọng nói", &[web("Đọc chính tả", "mic", RED), with(large("Đọc to", "volume-2", TEAL, Act::DocReview), "aloud")]),
];

const INSERT: &[Group] = &[
    group("Trang", &[opens("Trang bìa ▾", "book-open", INDIGO, Popup::Covers), large("Ngắt trang", "separator-horizontal", ORANGE, Act::PageBreak), large("Đường kẻ", "minus", SLATE, Act::Rule), opens("Từ tệp ▾", "file-plus", SKY, Popup::DocFiles)]),
    group("Bảng", &[TABLE]),
    group("Minh hoạ", &[PICTURE, opens("Hình ▾", "shapes", ORANGE, Popup::Shapes), opens("Biểu đồ ▾", "chart-column", BLUE, Popup::Charts), opens("SmartArt ▾", "workflow", VIOLET, Popup::Diagrams), opens("Biểu tượng ▾", "sparkles", AMBER, Popup::DocIcons), with(large("Mã QR", "qr-code", INK, Act::DocForm), "qr"), with(large("Bản vẽ", "pen", TEAL, Act::DocForm), "drawing")]),
    group("Liên kết", &[LINK, with(large("Dấu trang", "bookmark", AMBER, Act::DocForm), "bookmark"), with(large("Tham chiếu chéo", "link-2", BLUE, Act::DocForm), "refer"), with(large("Bình luận", "message-square", GOLD, Act::DocReview), "comment-new")]),
    group("Đầu & chân trang", &[opens("Đầu và chân trang ▾", "panel-top", SLATE, Popup::PageHeaders), opens("Số trang ▾", "hash", SLATE, Popup::PageNumber)]),
    group("Văn bản", &[opens("Khối dựng sẵn ▾", "square-stack", VIOLET, Popup::QuickParts), opens("Hộp chữ ▾", "text-cursor-input", INDIGO, Popup::TextBoxes), opens("Chữ cái lớn ▾", "type", TEAL, Popup::DropCap), opens("WordArt ▾", "type", ORANGE, Popup::WordArt), opens("Dòng chữ ký ▾", "signature", BLUE, Popup::Signatures), opens("Ngày & giờ ▾", "calendar", TEAL, Popup::Dates), opens("Chip thông minh ▾", "layout-template", GREEN, Popup::Chips)]),
    group("Ký hiệu", &[opens("Công thức ▾", "sigma", INDIGO, Popup::Equations), opens("Ký hiệu ▾", "omega", DEEP_TEAL, Popup::Symbols)]),
];

const DRAW: &[Group] = &[group("Công cụ vẽ", &[opens("Bút vẽ ▾", "pen", INK, Popup::Pens), large("Dạ quang", "highlighter", GOLD, Act::DocMarker), large("Tẩy nét", "eraser", RED, Act::DocEraser)])];

const DESIGN: &[Group] = &[
    group("Định dạng tài liệu", &[opens("Đổi chủ đề ▾", "palette", ORANGE, Popup::Themes), opens("Bộ màu ▾", "paintbrush", RED, Popup::ThemeColors), opens("Bộ phông ▾", "type", BLUE, Popup::ThemeFonts), opens("Giãn đoạn ▾", "unfold-vertical", TEAL, Popup::Gaps)]),
    group("Nền trang", &[opens("Hình mờ ▾", "stamp", SLATE, Popup::Watermark), opens("Màu trang ▾", "paint-bucket", AMBER, Popup::PageColor), with(large("Viền trang", "square", VIOLET, Act::PageForm), "border")]),
];

const LAYOUT: &[Group] = &[
    group("Thiết lập trang", &[opens("Lề ▾", "proportions", BLUE, Popup::Margins), large("Xoay giấy", "rotate-cw", TEAL, Act::Orientation), opens("Khổ giấy ▾", "file", INDIGO, Popup::PaperSize), opens("Cột ▾", "columns-3", VIOLET, Popup::PageColumns), opens("Căn dọc ▾", "unfold-vertical", SLATE, Popup::PageAlign)]),
    group("Ngắt", &[large("Ngắt trang", "separator-horizontal", ORANGE, Act::PageBreak), opens("Ngắt phần ▾", "split", SLATE, Popup::PageBreaks), opens("Số dòng ▾", "hash", SLATE, Popup::LineNumbers), opens("Ngắt từ ▾", "scissors", TEAL, Popup::DocHyphens)]),
    Group {
        title: "Đoạn văn",
        large: &[],
        upper: &[compact("Thêm thụt lề", "list-indent-increase", INK, Act::Indent), compact_opens("Ngắt dòng và trang ▾", "square-stack", INK, Popup::DocKeep)],
        lower: &[compact("Bớt thụt lề", "list-indent-decrease", INK, Act::Outdent), compact_opens("Giãn dòng ▾", "unfold-vertical", INK, Popup::LineHeight)],
        after: &[],
    },
    group("Sắp xếp", &[with(large("Nhóm ảnh", "group", VIOLET, Act::DocPicture), "group"), opens("Danh sách ảnh ▾", "list", TEAL, Popup::PictureList)]),
];

const REFERENCES: &[Group] = &[
    group("Mục lục", &[opens("Mục lục ▾", "list", BLUE, Popup::Contents)]),
    group("Chú thích", &[with(large("Chèn chú thích", "sticky-note", AMBER, Act::DocForm), "foot"), with(large("Chèn chú thích cuối", "file-text", SLATE, Act::DocForm), "end"), opens("Chú thích ▾", "list-ordered", TEAL, Popup::Notes)]),
    group("Trích dẫn & thư mục", &[opens("Chèn trích dẫn ▾", "quote", INDIGO, Popup::Citations), opens("Thư mục tài liệu ▾", "book-open", TEAL, Popup::Sources)]),
    group("Nhãn", &[opens("Nhãn ▾", "image", GREEN, Popup::Captions), opens("Chỉ mục ▾", "hash", VIOLET, Popup::IndexMarks)]),
];

const MAILINGS: &[Group] = &[
    group("Tạo", &[with(large("Phong bì", "mail", BLUE, Act::DocMail), "envelope"), with(large("Nhãn dán", "layout-grid", TEAL, Act::DocMail), "labels")]),
    group("Bắt đầu trộn thư", &[opens("Bắt đầu trộn ▾", "file-text", ORANGE, Popup::MergeKinds), opens("Chọn danh sách ▾", "users", BLUE, Popup::MergeLists), opens("Sửa danh sách ▾", "list-checks", TEAL, Popup::MergeEdit)]),
    Group {
        title: "Soạn & chèn trường",
        large: &[with(large("Khối địa chỉ", "text-align-start", SLATE, Act::DocMail), "address"), with(large("Dòng chào", "message-square", GOLD, Act::DocMail), "greeting"), opens("Chèn trường ▾", "code-xml", INDIGO, Popup::MergeFields), opens("Quy tắc ▾", "workflow", VIOLET, Popup::MergeRules)],
        upper: &[compact_opens("Khớp trường ▾", "link-2", INK, Popup::MergeMatch)],
        lower: &[with(compact("Tô sáng trường", "highlighter", INK, Act::DocMail), "lit"), with(compact("Cập nhật nhãn", "rotate-cw", INK, Act::DocMail), "relabel")],
        after: &[],
    },
    Group {
        title: "Xem trước",
        large: &[with(large("Xem kết quả", "eye", BLUE, Act::DocMail), "preview")],
        upper: &[with(small("Bản ghi đầu", "chevrons-left", INK, Act::DocMail), "go-first"), with(small("Bản ghi trước", "chevron-left", INK, Act::DocMail), "go-back"), with(small("Bản ghi sau", "chevron-right", INK, Act::DocMail), "go-next"), with(small("Bản ghi cuối", "chevrons-right", INK, Act::DocMail), "go-last")],
        lower: &[with(compact("Tìm người nhận", "search", INK, Act::DocMail), "find"), with(compact("Kiểm tra lỗi", "circle-question-mark", INK, Act::DocMail), "check")],
        after: &[],
    },
    group("Hoàn tất", &[opens("Hoàn tất & trộn ▾", "file-check", GREEN, Popup::MergeFinish)]),
];

const REVIEW: &[Group] = &[
    group("Soát lỗi", &[with(large("Chính tả & ngữ pháp", "square-check", GREEN, Act::DocReview), "faults"), large("Đếm từ", "hash", SLATE, Act::WordCount), with(large("Từ đồng nghĩa", "replace", VIOLET, Act::DocForm), "synonyms"), with(large("Tự sửa", "zap", AMBER, Act::DocText), "autocorrect")]),
    group("Ngôn ngữ", &[web("Dịch", "languages", BLUE), opens("Ngôn ngữ ▾", "book-open", SKY, Popup::DocLanguages), with(large("Trợ năng", "accessibility", TEAL, Act::DocReview), "barriers")]),
    group("Bình luận & theo dõi", &[opens("Bình luận ▾", "message-square", GOLD, Popup::Comments), opens("Theo dõi thay đổi ▾", "file-pen", ORANGE, Popup::Tracking), opens("Chấp nhận ▾", "file-check", GREEN, Popup::Accepting), opens("Từ chối ▾", "x", RED, Popup::Rejecting), with(large("So sánh", "columns-3", VIOLET, Act::DocReview), "compare")]),
    group("Bảo vệ", &[opens("Hạn chế sửa ▾", "eye", AMBER, Popup::Guarding), with(large("Đặt mật khẩu", "lock", RED, Act::DocReview), "password")]),
];

const VIEW: &[Group] = &[
    group("Dạng xem", &[opens("Bố cục ▾", "file-text", BLUE, Popup::DocViews), large("Chế độ đọc", "book-open", INDIGO, Act::DocReading), with(large("Dàn ý", "list", TEAL, Act::DocPanel), "outline"), large("Toàn màn hình", "maximize-2", BLUE, Act::FullScreen)]),
    Group {
        title: "Thu phóng",
        large: &[large("Vừa bề rộng", "move-horizontal", SLATE, Act::FitWidth), large("100%", "search", SLATE, Act::ZoomReset)],
        upper: &[small("Thu nhỏ (Ctrl+-)", "zoom-out", INK, Act::ZoomOut), choice("Mức thu phóng", Popup::Zoom, 96.0), small("Phóng to (Ctrl+=)", "zoom-in", INK, Act::ZoomIn)],
        lower: &[with(compact("Một trang", "file", INK, Act::DocView), "one"), with(compact("Nhiều trang", "square-stack", INK, Act::DocView), "many")],
        after: &[],
    },
    group("Di chuyển", &[large("Đến trang", "corner-down-right", SLATE, Act::GoToPage)]),
    group("Hiển thị", &[large("Thước kẻ", "pencil-ruler", SLATE, Act::DocRuler), large("Ngăn điều hướng", "panel-left", TEAL, Act::DocPanel), large("Ký hiệu ¶", "type", INK, Act::DocSigns), with(large("Phím tắt", "keyboard", VIOLET, Act::DocText), "shortcuts"), web("Macro", "play", GREEN)]),
];

pub(crate) const RIBBON: [&[Group]; 10] = [FILE, HOME, INSERT, DRAW, DESIGN, LAYOUT, REFERENCES, MAILINGS, REVIEW, VIEW];

const ON_TABLE: &[Group] = &[
    Group {
        title: "Hàng & Cột",
        large: &[],
        upper: &[with(compact("Hàng phía trên", "arrow-up-to-line", INK, Act::InsertRow), "above"), with(compact("Cột bên trái", "arrow-left", INK, Act::InsertColumn), "left")],
        lower: &[with(compact("Hàng phía dưới", "arrow-down-to-line", INK, Act::InsertRow), "below"), with(compact("Cột bên phải", "arrow-right", INK, Act::InsertColumn), "right")],
        after: &[],
    },
    group("Xoá", &[large("Xoá hàng", "rows-3", RED, Act::DeleteRow), large("Xoá cột", "columns-3", RED, Act::DeleteColumn), large("Xoá bảng", "trash-2", RED, Act::DeleteTable)]),
    group("Kiểu bảng", &[opens("Màu nền ô ▾", "paint-bucket", AMBER, Popup::Fill), opens("Viền và kiểu bảng ▾", "table-properties", GREEN, Popup::TableLook), opens("Gộp ô ▾", "group", VIOLET, Popup::Merging), opens("Kích thước ▾", "proportions", BLUE, Popup::TableSize)]),
    group("Dữ liệu", &[with(large("Sắp xếp", "list-filter", BLUE, Act::DocTable), "sort"), with(large("Công thức", "sigma", INDIGO, Act::DocTable), "sum"), with(large("Thành chữ", "file-text", SLATE, Act::DocTable), "to-text")]),
];

const ON_PICTURE: &[Group] = &[
    Group {
        title: "Sắp xếp",
        large: &[],
        upper: &[with(compact("Cùng dòng", "type", INK, Act::DocPicture), "wrap=inline"), with(compact("Trái", "text-align-start", INK, Act::DocPicture), "align=left")],
        lower: &[with(compact("Giữa", "text-align-center", INK, Act::DocPicture), "align=center"), with(compact("Phải", "text-align-end", INK, Act::DocPicture), "align=right")],
        after: &[],
    },
    group("Bố cục", &[with(large("Kéo tự do", "text-wrap", VIOLET, Act::DocPicture), "wrap=front"), opens("Bao chữ ▾", "text-wrap", VIOLET, Popup::PictureWrap), opens("Vị trí ▾", "move-horizontal", BLUE, Popup::PicturePlace), opens("Thứ tự ▾", "layers", GOLD, Popup::PictureOrder), opens("Xoay ▾", "rotate-cw", TEAL, Popup::PictureTurn)]),
    group("Kích thước", &[opens("Cỡ ảnh ▾", "proportions", BLUE, Popup::PictureSize)]),
    group("Kiểu ảnh", &[opens("Khung ▾", "square-round-corner", AMBER, Popup::PictureFrame), with(large("Sửa ảnh", "sliders-horizontal", TEAL, Act::DocPicture), "edit"), opens("Hiệu ứng ▾", "sparkles", VIOLET, Popup::PictureEffects), with(large("Thay ảnh", "replace", GREEN, Act::DocPicture), "replace"), with(large("Đặt lại ảnh", "rotate-ccw", SLATE, Act::DocPicture), "reset")]),
    group("Ảnh", &[with(large("Định dạng", "image", SKY, Act::DocPicture), "format"), with(large("Xoá ảnh", "trash-2", RED, Act::DocPicture), "delete")]),
];

pub(super) const TABLE_TAB: usize = 0;
pub(super) const PICTURE_TAB: usize = 1;
pub(crate) const CONTEXTS: &[(&str, &[Group])] = &[("Bảng", ON_TABLE), ("Hình ảnh", ON_PICTURE)];
