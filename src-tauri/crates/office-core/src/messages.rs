use crate::error::CoreError;

pub(crate) const CONFLICT_KEPT: &str = "Đã giữ các thay đổi khác nhau trong bản xung đột. Nếu tệp vừa được sửa trên thiết bị khác, thao tác xóa được bỏ qua.";
pub(crate) const WAITING_FOR_CLOSE: &str = "Tài liệu đã thay đổi trên thiết bị khác. Đóng tài liệu để lưu bản xung đột riêng.";
const TOO_LARGE: &str = "Tài liệu này lớn hơn mức trình duyệt xử lý được khi đồng bộ (trên 512 MiB dữ liệu hoặc 256 MiB sau nén). Bản lưu trên máy vẫn được giữ nguyên; hãy tách bớt nội dung hoặc lịch sử phiên bản rồi thử lại.";
const SESSION_ENDED: &str = "Phiên đăng nhập đã thay đổi hoặc hết hạn. Hãy đăng nhập lại đúng tài khoản để tiếp tục đồng bộ; các thay đổi vẫn được giữ trên máy.";
const INVALID_DATA: &str = "Dữ liệu đồng bộ không hợp lệ hoặc đã hỏng. Ứng dụng chưa áp dụng dữ liệu này; các bản lưu trên máy vẫn được giữ nguyên.";
const NO_PERMISSION: &str = "Tài khoản hiện tại chưa có quyền đồng bộ kho tài liệu này. Hãy kiểm tra tài khoản đăng nhập; các thay đổi vẫn được giữ trên máy.";
const NO_QUOTA: &str = "Hạn mức đồng bộ tạm thời đã hết. Các thay đổi vẫn được giữ trên máy và sẽ được thử lại khi dịch vụ cho phép.";
const NO_CONNECTION: &str = "Chưa kết nối được với dịch vụ đồng bộ. Các thay đổi vẫn được giữ trên máy và sẽ được thử lại khi có mạng.";
const CHANGED_ELSEWHERE: &str = "Tài liệu đang được cập nhật trên thiết bị khác. Các thay đổi vẫn được giữ trên máy; ứng dụng sẽ thử đồng bộ lại.";
const DISK_FULL: &str = "Chưa lưu được thay đổi vào bộ nhớ của máy. Hãy giải phóng dung lượng rồi lưu lại; thay đổi vẫn nằm trong hàng đợi và chưa được tải lên.";
const RETRYING: &str = "Chưa thể đồng bộ tài liệu. Các thay đổi vẫn được giữ trên máy; ứng dụng sẽ thử lại.";

pub(crate) fn is_offline(error: &CoreError) -> bool {
    error.is(&["unavailable", "deadline-exceeded"])
}

pub(crate) fn describe(error: &CoreError) -> &'static str {
    match error.code() {
        "cloud/payload-too-large" => TOO_LARGE,
        "cloud/account-changed" | "unauthenticated" | "auth/user-token-expired" => SESSION_ENDED,
        "cloud/invalid-data" => INVALID_DATA,
        "permission-denied" => NO_PERMISSION,
        "resource-exhausted" => NO_QUOTA,
        "unavailable" | "deadline-exceeded" => NO_CONNECTION,
        "aborted" => CHANGED_ELSEWHERE,
        "store/disk-full" => DISK_FULL,
        _ => RETRYING,
    }
}

pub(crate) fn unreadable(name: Option<&str>) -> String {
    let document = name.map_or_else(|| "một tài liệu".to_owned(), |name| format!("tài liệu “{name}”"));
    format!("Chưa tải được {document} từ đám mây. Các tài liệu khác vẫn đồng bộ bình thường; ứng dụng sẽ tự thử lại sau, hoặc hãy bấm “Đồng bộ ngay”.")
}
