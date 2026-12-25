use crate::desk::parts::tints::{AMBER, BLUE, DEEP_TEAL, GOLD, GREEN, INK, RED, SKY, SLATE, VIOLET};
use crate::desk::parts::{choice, compact, group, large, letters, small, web};
use crate::desk::{Group, Item};
use crate::{Act, Popup};

const fn tip(item: Item, hint: &'static str) -> Item {
    Item { hint, ..item }
}

const ZOOMS: &[Item] = &[small("Thu nhỏ (Ctrl+-)", "zoom-out", INK, Act::ZoomOut), choice("Mức thu phóng", Popup::Zoom, 96.0), small("Phóng to (Ctrl+=)", "zoom-in", INK, Act::ZoomIn)];

const FILE: &[Group] = &[
    group(
        "Tệp",
        &[
            tip(large("Mở tệp PDF", "folder-open", AMBER, Act::ImportFile), "Mở một tệp PDF từ máy vào tài liệu này"),
            tip(large("Lưu", "save", BLUE, Act::Save), "Lưu tài liệu (Ctrl+S)"),
            tip(large("Tải xuống", "download", RED, Act::ExportFile), "Tải tệp PDF về máy"),
            tip(large("In", "printer", SLATE, Act::Print), "In tài liệu (Ctrl+P)"),
            tip(web("Chia sẻ", "share-2", SKY), "Gửi tệp PDF qua bảng chia sẻ của hệ thống"),
        ],
    ),
    group(
        "Thông tin",
        &[
            tip(large("Lịch sử phiên bản", "history", VIOLET, Act::History), "Xem và xoá các phiên bản đã lưu"),
            tip(web("Lưu bản chụp", "camera", GREEN), "Lưu một bản chụp của tài liệu vào lịch sử"),
            tip(large("Thuộc tính", "info", DEEP_TEAL, Act::Properties), "Sửa tiêu đề, tác giả, chủ đề và từ khoá lưu trong tệp PDF"),
        ],
    ),
    group("Đóng", &[tip(large("Đóng", "x", SLATE, Act::Close), "Lưu và quay lại danh sách tệp")]),
];

const HOME: &[Group] = &[
    group(
        "Tài liệu",
        &[
            tip(large("Lưu", "save", BLUE, Act::Save), "Lưu tài liệu (Ctrl+S)"),
            tip(large("In", "printer", SLATE, Act::Print), "In tài liệu (Ctrl+P)"),
            tip(large("Sao chép chữ trang", "copy", SKY, Act::CopyText), "Sao chép toàn bộ chữ của trang đang xem vào bộ nhớ tạm"),
        ],
    ),
    Group {
        title: "Trang",
        large: &[],
        upper: &[
            small("Trang đầu (Alt+Home)", "chevrons-left", INK, Act::FirstPage),
            small("Trang trước", "chevron-left", INK, Act::PreviousPage),
            small("Trang sau", "chevron-right", INK, Act::NextPage),
            small("Trang cuối (Alt+End)", "chevrons-right", INK, Act::LastPage),
        ],
        lower: &[compact("Đến trang", "corner-down-right", INK, Act::GoToPage)],
        after: &[],
    },
    Group {
        title: "Thu phóng",
        large: &[],
        upper: ZOOMS,
        lower: &[
            small("Vừa chiều rộng khung (Ctrl+0)", "move-horizontal", INK, Act::FitWidth),
            letters("100%", "Kích thước thật 100%", Act::ZoomReset, ""),
            small("Xoay hướng xem sang trái", "rotate-ccw", INK, Act::TurnLeft),
            small("Xoay hướng xem sang phải", "rotate-cw", INK, Act::TurnRight),
        ],
        after: &[],
    },
];

const TOOLKIT: &[Group] = &[
    group("Tạo PDF", &[web("Create PDF", "file-pen", RED), web("Create and play", "play", RED), web("Create and share", "share", RED)]),
    group(
        "Chỉnh sửa trang",
        &[
            tip(web("Sign", "signature", SLATE), "Ký tay rồi chèn chữ ký vào trang PDF"),
            tip(large("PDF Split", "split", SKY, Act::Split), "Tách các trang PDF thành tệp riêng"),
            tip(large("PDF Merge", "layers", BLUE, Act::MergeFiles), "Ghép nối nhiều tệp PDF lại với nhau"),
            tip(large("Crop Pages", "crop", GREEN, Act::Crop), "Cắt lề trang PDF (Crop Pages)"),
            tip(large("PDF Compressor", "minimize-2", AMBER, Act::Compress), "Nén giảm dung lượng tệp PDF (Compressor)"),
        ],
    ),
    group(
        "Chuyển đổi",
        &[
            tip(large("PDF to Text", "file-text", RED, Act::ExportText), "Trích toàn bộ chữ của tệp PDF ra tệp văn bản (.txt)"),
            web("To Image-only PDF", "image", SLATE),
            web("PDF to Picture", "image", GREEN),
            web("OCR PDF", "scan-text", VIOLET),
            web("Sửa chữ OCR", "type", VIOLET),
        ],
    ),
    group("Tuỳ chọn", &[tip(web("Keep Document Attributes", "file-check", SLATE), "Giữ tiêu đề, tác giả và ngày sửa gốc của tệp khi ký, ghép, cắt, nén hoặc tách")]),
];

const INSERT: &[Group] = &[
    group(
        "Trang",
        &[
            tip(web("Chữ ký", "signature", SLATE), "Ký tay rồi chèn chữ ký vào trang PDF"),
            tip(large("Trang trống", "file-plus", BLUE, Act::BlankPage), "Chèn một trang trống ngay sau trang đang xem"),
            tip(large("Ảnh thành trang", "image-plus", GREEN, Act::ImagePage), "Chèn ảnh PNG, JPG hoặc WebP thành một trang mới sau trang đang xem"),
            tip(large("Trang từ tệp PDF", "layers", VIOLET, Act::MergeFiles), "Thêm các trang từ tệp PDF khác vào cuối tài liệu"),
        ],
    ),
    group(
        "Đánh dấu",
        &[
            tip(large("Số trang", "hash", AMBER, Act::NumberPages), "Đánh số lên mọi trang của tệp PDF"),
            tip(web("Hình mờ", "stamp", VIOLET), "Chèn chữ hoặc ảnh mờ lên mọi trang của tệp PDF"),
            tip(web("Ghi chú", "sticky-note", GOLD), "Thêm ghi chú cho tài liệu"),
        ],
    ),
];

const VIEW: &[Group] = &[
    Group {
        title: "Thu phóng",
        large: &[
            tip(large("Vừa chiều rộng", "move-horizontal", BLUE, Act::FitWidth), "Vừa chiều rộng khung (Ctrl+0)"),
            tip(large("Kích thước thật", "rectangle-horizontal", SLATE, Act::ZoomReset), "Kích thước thật 100%"),
        ],
        upper: ZOOMS,
        lower: &[],
        after: &[],
    },
    group(
        "Hướng xem",
        &[
            tip(large("Xoay trái", "rotate-ccw", SLATE, Act::TurnLeft), "Xoay hướng xem sang trái, không đổi tệp"),
            tip(large("Xoay phải", "rotate-cw", SLATE, Act::TurnRight), "Xoay hướng xem sang phải, không đổi tệp"),
        ],
    ),
    group(
        "Hiển thị",
        &[
            tip(large("Trang thu nhỏ", "panel-left", SKY, Act::Thumbs), "Ẩn hoặc hiện bảng trang thu nhỏ bên trái"),
            tip(web("Bảng ghi chú", "sticky-note", GOLD), "Ẩn hoặc hiện bảng ghi chú bên phải"),
        ],
    ),
    group(
        "Chế độ xem",
        &[
            tip(web("Trình chiếu", "play", RED), "Trình chiếu từng trang toàn màn hình"),
            tip(large("Toàn màn hình", "maximize", SLATE, Act::FullScreen), "Xem trình soạn PDF toàn màn hình"),
        ],
    ),
];

const TOOLS: &[Group] = &[
    group(
        "Sắp xếp trang",
        &[
            tip(large("Xoay trang", "rotate-cw", BLUE, Act::RotatePages), "Xoay trang và lưu hướng mới vào tệp PDF"),
            tip(large("Xoá trang", "file-minus", RED, Act::DeletePages), "Xoá các trang khỏi tệp PDF"),
            tip(large("Trích trang", "file-output", GREEN, Act::ExtractPages), "Trích các trang ra tệp PDF riêng"),
            tip(large("Trang trống", "file-plus", VIOLET, Act::BlankPage), "Chèn một trang trống ngay sau trang đang xem"),
        ],
    ),
    group(
        "Xử lý tệp",
        &[
            tip(large("Ghép tệp", "layers", BLUE, Act::MergeFiles), "Ghép nhiều tệp PDF vào tài liệu này"),
            tip(large("Cắt lề", "crop", GREEN, Act::Crop), "Cắt lề trang PDF"),
            tip(large("Nén tệp", "minimize-2", AMBER, Act::Compress), "Nén giảm dung lượng tệp PDF"),
        ],
    ),
    group(
        "Chuyển đổi",
        &[
            tip(web("OCR", "scan-text", VIOLET), "Nhận dạng chữ từ tài liệu scan"),
            tip(large("Ra văn bản", "file-text", RED, Act::ExportText), "Trích chữ của tệp PDF ra tệp .txt"),
            tip(web("Ra ảnh", "image", GREEN), "Xuất từng trang thành ảnh PNG hoặc JPG"),
        ],
    ),
];

const HELP: &[Group] = &[group(
    "Trợ giúp",
    &[
        tip(web("Phím tắt", "keyboard", BLUE), "Xem các phím tắt của trình soạn PDF"),
        tip(web("Hướng dẫn", "book-open", GREEN), "Xem mỗi tab dùng để làm gì"),
    ],
)];

pub(crate) const RIBBON: [&[Group]; 7] = [FILE, HOME, TOOLKIT, INSERT, VIEW, TOOLS, HELP];
