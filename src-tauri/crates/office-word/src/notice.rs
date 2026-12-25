use std::fmt;

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum Notice {
    DrawnObjects,
    LinkedPictures,
    MissingPictures,
    DeepTables,
}

impl fmt::Display for Notice {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::DrawnObjects => "Đã nạp tệp Word. Một số biểu đồ hoặc sơ đồ chỉ hiện dưới dạng ảnh, chưa sửa được ở đây.",
            Self::LinkedPictures => "Đã nạp tệp Word. Một số ảnh nằm ngoài tệp nên chỉ hiện khung giữ chỗ.",
            Self::MissingPictures => "Đã nạp tệp Word. Một số ảnh có định dạng chưa đọc được nên chỉ hiện khung giữ chỗ.",
            Self::DeepTables => "Đã nạp tệp Word. Bảng lồng quá nhiều lớp được chuyển thành đoạn văn.",
        })
    }
}
