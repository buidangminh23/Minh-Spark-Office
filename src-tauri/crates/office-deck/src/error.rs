use std::fmt;

#[derive(Debug)]
pub enum DeckError {
    LegacyFormat,
    PasswordProtected,
    Damaged(String),
    TooManyParts,
    TooLarge,
    NotPresentation,
    NoSlides,
    MissingSlide(usize),
    InvalidSlide(usize),
    Content(String),
    Package(String),
}

impl fmt::Display for DeckError {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::LegacyFormat => formatter.write_str("Tệp .ppt là định dạng PowerPoint cũ. Hãy mở bằng PowerPoint và lưu lại thành .pptx."),
            Self::PasswordProtected => formatter.write_str("Tệp PowerPoint được đặt mật khẩu. Hãy gỡ mật khẩu trong PowerPoint rồi mở lại."),
            Self::Damaged(_) => formatter.write_str("Tệp Office bị hỏng, tải về chưa đủ hoặc nội dung không khớp phần mở rộng. Hãy mở và lưu lại từ ứng dụng gốc."),
            Self::TooManyParts => formatter.write_str("Tệp Office có quá nhiều thành phần."),
            Self::TooLarge => formatter.write_str("Nội dung giải nén của tệp vượt giới hạn 200 MB."),
            Self::NotPresentation => formatter.write_str("Tệp không phải bài trình chiếu PowerPoint hợp lệ."),
            Self::NoSlides => formatter.write_str("Tệp PowerPoint không có trang chiếu để mở."),
            Self::MissingSlide(number) => write!(formatter, "Thiếu dữ liệu trang chiếu {number}."),
            Self::InvalidSlide(number) => write!(formatter, "Dữ liệu trang chiếu {number} không hợp lệ."),
            Self::Content(detail) => write!(formatter, "Nội dung bài trình chiếu không đọc được: {detail}"),
            Self::Package(detail) => write!(formatter, "Không tạo được tệp PowerPoint: {detail}"),
        }
    }
}

impl std::error::Error for DeckError {}

impl From<serde_json::Error> for DeckError {
    fn from(error: serde_json::Error) -> Self {
        Self::Content(error.to_string())
    }
}
