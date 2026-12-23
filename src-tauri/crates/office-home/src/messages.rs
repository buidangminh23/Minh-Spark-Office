use crate::SyncMode;
use office_core::{SyncState, SyncStatus};

pub const ACTION_FAILED: &str = "Chưa thực hiện được thao tác với tệp. Hãy thử lại.";
pub const LIST_FAILED: &str = "Chưa đọc được danh sách tài liệu trên máy. Hãy thử lại.";
pub const SIGN_OUT_FAILED: &str = "Chưa đăng xuất được. Vui lòng thử lại.";

pub struct SyncText {
    pub mode: SyncMode,
    pub short: &'static str,
    pub detail: &'static str,
}

pub const DRAFT: SyncText = SyncText {
    mode: SyncMode::Draft,
    short: "Lưu trên máy",
    detail: "Đăng nhập Google để đồng bộ tài liệu với bản web và ứng dụng máy tính.",
};

pub fn sync_text(status: &SyncStatus) -> SyncText {
    let (mode, short, detail) = match status.state {
        SyncState::Connecting => (SyncMode::Connecting, "Đang kết nối", "Đang kết nối với kho tài liệu của tài khoản."),
        SyncState::Syncing => (SyncMode::Syncing, "Đang đồng bộ", "Đang gửi thay đổi lên tài khoản."),
        SyncState::Synced => (SyncMode::Synced, "Đã đồng bộ", "Mọi thay đổi đã có trên web và ứng dụng máy tính."),
        SyncState::Offline => (SyncMode::Offline, "Ngoại tuyến", "Thay đổi được lưu trên máy và sẽ đồng bộ khi có mạng."),
        SyncState::Error => (SyncMode::Error, "Chưa đồng bộ", "Chưa đồng bộ được. Thay đổi vẫn được giữ trên máy."),
    };
    SyncText { mode, short, detail }
}

pub fn sign_in_error(code: &str) -> &'static str {
    match code {
        "auth/desktop-timeout" => "Yêu cầu đăng nhập đã hết hạn sau 5 phút. Hãy đăng nhập lại.",
        "auth/desktop-browser" => "Không mở được trình duyệt mặc định. Hãy kiểm tra trình duyệt rồi thử lại.",
        "auth/desktop-invalid-payload" => "Dữ liệu đăng nhập nhận về không hợp lệ. Hãy đăng nhập lại.",
        "unavailable" | "deadline-exceeded" => "Không kết nối được với Google. Hãy kiểm tra mạng rồi thử lại.",
        "auth/user-disabled" => "Tài khoản này đã bị vô hiệu hóa. Vui lòng liên hệ quản trị viên.",
        _ => "Không thể hoàn tất đăng nhập. Vui lòng thử lại sau.",
    }
}
