#[derive(Clone, Copy, Debug)]
pub struct ColorScheme {
    pub id: &'static str,
    pub label: &'static str,
    pub colors: [&'static str; 5],
}

#[derive(Clone, Copy, Debug)]
pub struct FontPair {
    pub id: &'static str,
    pub label: &'static str,
    pub title: &'static str,
    pub body: &'static str,
}

const fn scheme(id: &'static str, label: &'static str, colors: [&'static str; 5]) -> ColorScheme {
    ColorScheme { id, label, colors }
}

const fn pair(id: &'static str, label: &'static str, title: &'static str, body: &'static str) -> FontPair {
    FontPair { id, label, title, body }
}

pub const COLOR_SCHEMES: [ColorScheme; 22] = [
    scheme("office", "Office", ["#D83B01", "#107C41", "#0078D4", "#1E293B", "#475569"]),
    scheme("office-2013", "Office 2013 - 2022", ["#4472C4", "#ED7D31", "#A5A5A5", "#1F2937", "#44546A"]),
    scheme("grayscale", "Thang xám", ["#404040", "#7F7F7F", "#A6A6A6", "#000000", "#404040"]),
    scheme("blue-warm", "Xanh ấm", ["#4A66AC", "#629DD1", "#297FD5", "#242852", "#3B4A6B"]),
    scheme("blue", "Xanh dương", ["#0F6FC6", "#009DD9", "#0BD0D9", "#17406D", "#334155"]),
    scheme("blue-green", "Xanh lam lục", ["#3494BA", "#58B6C0", "#75BDA7", "#373545", "#475569"]),
    scheme("green", "Xanh lá", ["#549E39", "#8AB833", "#C0CF3A", "#455F51", "#3F4E45"]),
    scheme("green-yellow", "Lục vàng", ["#99CB38", "#63A537", "#37A76F", "#455F51", "#475569"]),
    scheme("yellow", "Vàng", ["#FFCA08", "#F8931D", "#CE8D3E", "#39302A", "#4B3F35"]),
    scheme("yellow-orange", "Vàng cam", ["#F0A22E", "#A5644E", "#B58B80", "#4E3B30", "#5B4A3E"]),
    scheme("orange", "Cam", ["#E48312", "#BD582C", "#865640", "#637052", "#4B5563"]),
    scheme("orange-red", "Cam đỏ", ["#D34817", "#9B2D1F", "#A28E6A", "#696464", "#4B5563"]),
    scheme("red-orange", "Đỏ cam", ["#E84C22", "#FFBD47", "#B64926", "#505046", "#4B5563"]),
    scheme("red", "Đỏ", ["#A5300F", "#D55816", "#E19825", "#323232", "#4B4B4B"]),
    scheme("red-violet", "Đỏ tím", ["#E32D91", "#C830CC", "#4EA6DC", "#454551", "#4B5563"]),
    scheme("violet", "Tím", ["#AD84C6", "#8784C7", "#5D739A", "#373545", "#4B5563"]),
    scheme("violet-2", "Tím II", ["#92278F", "#9B57D3", "#755DD9", "#632E62", "#4B5563"]),
    scheme("median", "Trung vị", ["#94B6D2", "#DD8047", "#A5AB81", "#775F55", "#5B4A3E"]),
    scheme("paper", "Giấy", ["#A5B592", "#F3A447", "#E7BC29", "#444D26", "#4B5563"]),
    scheme("marquee", "Bảng hiệu", ["#418AB3", "#A6B727", "#F69200", "#5E5E5E", "#4B5563"]),
    scheme("slipstream", "Dòng chảy", ["#4E67C8", "#5ECCF3", "#A7EA52", "#212745", "#334155"]),
    scheme("aspect", "Diện mạo", ["#F07F09", "#9F2936", "#1B587C", "#323232", "#4B5563"]),
];

pub const FONT_PAIRS: [FontPair; 12] = [
    pair("office", "Office", "Segoe UI", "Segoe UI"),
    pair("calibri", "Calibri Light - Calibri", "Calibri Light", "Calibri"),
    pair("cambria", "Cambria - Calibri", "Cambria", "Calibri"),
    pair("arial", "Arial", "Arial", "Arial"),
    pair("times", "Times New Roman", "Times New Roman", "Times New Roman"),
    pair("montserrat", "Montserrat - Segoe UI", "Montserrat", "Segoe UI"),
    pair("playfair", "Playfair Display - Be Vietnam Pro", "Playfair Display", "Be Vietnam Pro"),
    pair("vietnam", "Be Vietnam Pro", "Be Vietnam Pro", "Be Vietnam Pro"),
    pair("roboto", "Roboto", "Roboto", "Roboto"),
    pair("georgia", "Georgia - Verdana", "Georgia", "Verdana"),
    pair("trebuchet", "Trebuchet MS", "Trebuchet MS", "Trebuchet MS"),
    pair("impact", "Arial Black - Arial", "Arial Black", "Arial"),
];

pub const BRANDS: [(&str, [&str; 5]); 4] = [
    ("Công Nghệ Hiện Đại (Tech Blue)", ["#0284C7", "#0F172A", "#F97316", "#1E293B", "#F8FAFC"]),
    ("Doanh Nghiệp Đẳng Cấp (Executive Navy)", ["#1E3A8A", "#B45309", "#D97706", "#0F172A", "#F1F5F9"]),
    ("Sáng Tạo Xanh Lá (Eco Emerald)", ["#059669", "#064E3B", "#10B981", "#064E3B", "#ECFDF5"]),
    ("Tối Giản Sang Trọng (Minimal Obsidian)", ["#8B5CF6", "#6366F1", "#EC4899", "#0B0F19", "#1E293B"]),
];
