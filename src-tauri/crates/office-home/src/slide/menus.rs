use super::object_tools::font_names;
use super::tools::tool;
use crate::app::App;
use crate::desk::menus::{choice, Line, Menu, COLORS};
use crate::{Act, Popup, PopupRow};
use office_slide::{Align, Element, Layout, Order, ShapeGroup, TextAlign, SHAPES};
use Line::{Do, Rule, Title};

pub(super) const SIZES: [&str; 17] = ["12", "14", "16", "18", "20", "24", "28", "32", "36", "40", "44", "48", "56", "64", "72", "80", "96"];
const LINE_HEIGHTS: [&str; 6] = ["1", "1.15", "1.5", "2", "2.5", "3"];
const OUTLINE_WIDTHS: [&str; 7] = ["0.5", "1", "1.5", "2", "3", "4", "6"];
const OPACITIES: [&str; 6] = ["100", "85", "70", "50", "30", "15"];
const RADII: [&str; 6] = ["0", "4", "8", "16", "24", "50"];
const HUNDREDTHS: f64 = 100.0;

pub(super) const LAYOUTS: [(Layout, &str); 9] = [
    (Layout::Title, "Trang tiêu đề"),
    (Layout::TitleContent, "Tiêu đề & Nội dung"),
    (Layout::Section, "Tiêu đề mục"),
    (Layout::TwoContent, "Hai nội dung"),
    (Layout::Comparison, "So sánh"),
    (Layout::TitleOnly, "Chỉ có tiêu đề"),
    (Layout::Blank, "Trống"),
    (Layout::ContentCaption, "Nội dung có chú thích"),
    (Layout::PictureCaption, "Hình ảnh có chú thích"),
];
pub(super) const ALIGNS: [(Align, &str); 6] = [
    (Align::Left, "Căn đối tượng sang trái"),
    (Align::Center, "Căn đối tượng vào giữa theo chiều ngang"),
    (Align::Right, "Căn đối tượng sang phải"),
    (Align::Top, "Căn đối tượng lên trên"),
    (Align::Middle, "Căn đối tượng vào giữa theo chiều dọc"),
    (Align::Bottom, "Căn đối tượng xuống dưới"),
];
pub(super) const ORDERS: [(Order, &str); 4] = [(Order::Front, "Lên trên cùng"), (Order::Forward, "Lên một lớp"), (Order::Backward, "Xuống một lớp"), (Order::Back, "Xuống dưới cùng")];
pub(super) const STEP_ALIGNS: [(Act, TextAlign); 4] = [(Act::Left, TextAlign::Left), (Act::Center, TextAlign::Center), (Act::Right, TextAlign::Right), (Act::Justify, TextAlign::Justify)];

const GROUPS: [(ShapeGroup, &str); 8] = [
    (ShapeGroup::Lines, "Đường kẻ"),
    (ShapeGroup::Rectangles, "Hình chữ nhật"),
    (ShapeGroup::Basic, "Hình cơ bản"),
    (ShapeGroup::Arrows, "Mũi tên"),
    (ShapeGroup::Equation, "Phép tính"),
    (ShapeGroup::Flowchart, "Lưu đồ"),
    (ShapeGroup::Stars, "Ngôi sao và dải băng"),
    (ShapeGroup::Callouts, "Chú thích"),
];

const BULLETS: &[Line] = &[
    Do("●  Chấm tròn đặc", Act::Bullets, "disc"),
    Do("○  Chấm tròn rỗng", Act::Bullets, "circle"),
    Do("■  Ô vuông", Act::Bullets, "square"),
    Do("✓  Dấu tích", Act::Bullets, "check"),
    Do("➤  Mũi tên nhỏ", Act::Bullets, "arrow"),
    Rule,
    Do("Bỏ dấu đầu dòng", Act::Bullets, "none"),
];
const STYLES: &[Line] = &[Do("Nét liền", Act::OutlineStyle, "solid"), Do("Nét đứt", Act::OutlineStyle, "dashed"), Do("Nét chấm", Act::OutlineStyle, "dotted")];
const ROTATIONS: &[Line] = &[
    Do("Xoay phải 90°", Act::TurnBy, "90"),
    Do("Xoay trái 90°", Act::TurnBy, "-90"),
    Do("Lật ngang", Act::FlipAcross, ""),
    Do("Lật dọc", Act::FlipDown, ""),
    Rule,
    Do("Kích thước và vị trí…", Act::Placement, ""),
];
const SPREADS: &[Line] = &[Rule, Do("Giãn đều theo chiều ngang", Act::Spread, "across"), Do("Giãn đều theo chiều dọc", Act::Spread, "down")];
const ON_OBJECT: &[Line] = &[
    Do("Cắt", Act::Cut, ""),
    Do("Sao chép", Act::Copy, ""),
    Do("Dán", Act::Paste, ""),
    Do("Nhân bản đối tượng", Act::Duplicate, ""),
    Rule,
    Do("Lên trên cùng", Act::Order, "0"),
    Do("Lên một lớp", Act::Order, "1"),
    Do("Xuống một lớp", Act::Order, "2"),
    Do("Xuống dưới cùng", Act::Order, "3"),
    Rule,
    Do("Nhóm", Act::Group, ""),
    Do("Bỏ nhóm", Act::Ungroup, ""),
    Do("Khoá hoặc mở khoá", Act::Lock, ""),
    Do("Kích thước và vị trí…", Act::Placement, ""),
    tool("Ngăn chọn…", "objects"),
    Rule,
    Do("Xoá", Act::Delete, ""),
];
const ON_SLIDE: &[Line] = &[
    Do("Dán", Act::Paste, ""),
    Rule,
    Do("Thêm trang chiếu mới", Act::NewSlide, "1"),
    Do("Nhân bản trang chiếu này", Act::DuplicateSlide, ""),
    Do("Ẩn hoặc hiện trang chiếu này", Act::HideSlide, ""),
    Do("Chuyển trang chiếu lên trên", Act::SlideUp, ""),
    Do("Chuyển trang chiếu xuống dưới", Act::SlideDown, ""),
    Rule,
    Do("Xoá trang chiếu này", Act::DeleteSlide, ""),
];

pub(super) fn short(value: f64) -> String {
    let rounded = (value * HUNDREDTHS).round() / HUNDREDTHS;
    rounded.to_string()
}

pub(super) fn indexed<T>(rows: &[(T, &str)], act: Act, app: &App) -> Vec<PopupRow> {
    rows.iter().zip(0..).map(|((_, label), index)| choice(&app.text.t(label), act, &index.to_string(), false)).collect()
}

impl App {
    pub(super) fn lines(&self, lines: &[Line]) -> Vec<PopupRow> {
        lines.iter().map(|line| self.line_row(line, "")).collect()
    }

    pub(super) fn picked_number(&self, read: impl Fn(&Element) -> Option<f64>) -> Option<f64> {
        self.with_deck(|deck| deck.picked().first().and_then(|element| read(element))).flatten()
    }

    fn shape_rows(&self, act: Act) -> Vec<PopupRow> {
        let group = |(group, title): &(ShapeGroup, &'static str)| {
            let shapes = SHAPES.iter().filter(|shape| shape.group == *group).map(|shape| choice(&self.text.t(shape.label), act, shape.id, false));
            std::iter::once(PopupRow { title: true, label: self.text.t(title).into(), ..PopupRow::default() }).chain(shapes).collect::<Vec<_>>()
        };
        GROUPS.iter().filter(|(group, _)| act == Act::Shape || *group != ShapeGroup::Lines).flat_map(group).collect()
    }

    fn slide_choices(&self, popup: Popup) -> Vec<PopupRow> {
        let tools = self.editor().get_tools();
        match popup {
            Popup::Font => font_names().into_iter().map(|name| choice(name, Act::Font, name, tools.font == name)).collect(),
            Popup::Size => self.size_rows(),
            Popup::LineHeight => LINE_HEIGHTS.iter().map(|height| choice(height, Act::LineHeight, height, tools.spacing == *height)).chain(self.lines(&[Rule, tool("Tùy chọn giãn dòng…", "paragraph")])).collect(),
            Popup::Layouts => indexed(&LAYOUTS, Act::NewSlide, self),
            Popup::Order => indexed(&ORDERS, Act::Order, self),
            Popup::AlignObjects => [indexed(&ALIGNS, Act::AlignObjects, self), self.lines(SPREADS)].concat(),
            Popup::Shapes => self.shape_rows(Act::Shape),
            Popup::ShapeKind => self.shape_rows(Act::ShapeKind),
            Popup::Bullets => self.lines(BULLETS),
            Popup::OutlineStyle => self.lines(STYLES),
            Popup::Rotation => self.lines(ROTATIONS),
            Popup::OnObject => self.lines(ON_OBJECT),
            Popup::OnThumb => [self.lines(ON_SLIDE), self.layout_rows()].concat(),
            Popup::Zoom => self.slide_zooms(),
            Popup::OutlineWidth => self.line_width_rows(Act::OutlineWidth, &OUTLINE_WIDTHS, " pt", self.picked_number(|element| element.fields.number("strokeWidth"))),
            Popup::Opacity => self.line_width_rows(Act::Opacity, &OPACITIES, "%", self.picked_number(|element| Some(element.opacity() * HUNDREDTHS))),
            Popup::Radius => self.line_width_rows(Act::Radius, &RADII, " px", self.picked_number(|element| element.fields.number("borderRadius"))),
            Popup::Fill => self.lines(&[Do("Không tô nền", Act::Fill, "")]),
            Popup::Outline => self.lines(&[Do("Không viền", Act::Outline, "")]),
            Popup::Highlight => self.lines(&[Do("Bỏ tô sáng", Act::Highlight, "")]),
            Popup::Background => self.lines(&[Title("Trang chiếu này"), Do("Dùng nền này cho mọi trang", Act::BackgroundAll, "")]),
            _ => self.tool_rows(popup),
        }
    }

    pub(crate) fn slide_menu(&self, popup: Popup) -> Menu {
        let colors = match popup {
            Popup::Ink => Some(("Màu chữ", Act::Ink)),
            Popup::Highlight => Some(("Màu tô sáng", Act::Highlight)),
            Popup::Fill => Some(("Màu tô hình", Act::Fill)),
            Popup::Outline => Some(("Màu viền", Act::Outline)),
            Popup::SlideTextOutline => Some(("Viền chữ", Act::SlideTextOutline)),
            Popup::Background => Some(("Màu nền trang chiếu", Act::Background)),
            Popup::SlidePen => {
                let (title, act, shown) = self.pen_colors();
                return Menu { rows: self.slide_choices(popup), colors: Some((self.text.t(title), act, shown)) };
            }
            _ => None,
        };
        Menu { rows: self.slide_choices(popup), colors: colors.map(|(title, act)| (self.text.t(title), act, &COLORS[..])) }
    }
}
