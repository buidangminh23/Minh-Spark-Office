use super::drawing::shapes;
use super::wordart::PRESETS;
use crate::app::App;
use crate::desk::menus::Line::{self, Do, Rule};
use crate::desk::menus::choice;
use crate::{Act, Popup, PopupRow};
use serde_json::Value;

const WRAPS: [(&str, &str); 7] = [
    ("Cùng dòng với chữ", "inline"),
    ("Bao quanh hình vuông", "square"),
    ("Bao sát", "tight"),
    ("Bao xuyên", "through"),
    ("Trên và dưới", "topBottom"),
    ("Sau chữ (kéo tự do)", "behind"),
    ("Trước chữ (kéo tự do)", "front"),
];
const FRAMES: [(&str, &str); 12] = [
    ("Không khung", ""),
    ("Viền mảnh", "thin"),
    ("Viền dày", "thick"),
    ("Đổ bóng", "shadow"),
    ("Bo góc", "rounded"),
    ("Hình tròn", "circle"),
    ("Ảnh in", "polaroid"),
    ("Bóng mềm", "soft-shadow"),
    ("Phản chiếu", "reflection"),
    ("Vát cạnh", "bevel"),
    ("Phối cảnh 3D, nghiêng trái", "tilt-left"),
    ("Phối cảnh 3D, nghiêng phải", "tilt-right"),
];
const SIZES: [&str; 4] = ["25%", "50%", "75%", "100%"];
const OTHER_SIZE: &[Line] = &[Do("Khác…", Act::DocPicture, "size")];
const TURNS: &[Line] = &[
    Do("Xoay phải 90°", Act::DocPicture, "turn=90"),
    Do("Xoay trái 90°", Act::DocPicture, "turn=-90"),
    Do("Xoay phải 15°", Act::DocPicture, "turn=15"),
    Do("Xoay trái 15°", Act::DocPicture, "turn=-15"),
    Do("Góc khác…", Act::DocPicture, "angle"),
    Rule,
    Do("Lật ngang", Act::DocPicture, "flip=flipH"),
    Do("Lật dọc", Act::DocPicture, "flip=flipV"),
];
const BOXES: &[Line] = &[
    Do("Hộp chữ đơn giản", Act::DocBox, "simple"),
    Do("Hộp nửa trang giữa", Act::DocBox, "half"),
    Do("Trích dẫn nổi", Act::DocBox, "quote"),
    Do("Thanh bên trái", Act::DocBox, "side-left"),
    Do("Thanh bên phải", Act::DocBox, "side-right"),
    Do("Ghi chú vàng", Act::DocBox, "note"),
    Do("Khối tối", Act::DocBox, "dark"),
];
const ON_BOX: &[Line] = &[Rule, Do("Định dạng hộp chữ này…", Act::DocBox, "format"), Do("Xoá hộp chữ này", Act::DocBox, "remove")];

impl App {
    fn doc_shape_rows(&self) -> Vec<PopupRow> {
        let mut group = "";
        let mut rows = Vec::new();
        for shape in shapes() {
            if shape.group != group {
                group = shape.group;
                rows.push(PopupRow { title: true, label: self.text.t(group).into(), ..PopupRow::default() });
            }
            rows.push(choice(&self.text.t(shape.label), Act::DocPicture, &format!("shape={}", shape.id), false));
        }
        rows
    }

    fn doc_picture_choices(&self, key: &str, lines: &[(&str, &str)]) -> Vec<PopupRow> {
        let now = self.doc_picture_attr(key);
        let now = now.as_ref().and_then(Value::as_str).unwrap_or_default();
        let named = |entry: &(&str, &str)| choice(&self.text.t(entry.0), Act::DocPicture, &format!("{key}={}", entry.1), now == entry.1);
        lines.iter().map(named).collect()
    }

    pub(super) fn doc_picture_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::Shapes => self.doc_shape_rows(),
            Popup::WordArt => PRESETS.iter().map(|preset| choice(&self.text.t(preset.label), Act::DocPicture, &format!("art={}", preset.id), false)).collect(),
            Popup::PictureWrap => self.doc_picture_choices("wrap", &WRAPS),
            Popup::PictureFrame => self.doc_picture_choices("frame", &FRAMES),
            Popup::PictureSize => self.doc_picture_choices("width", &SIZES.map(|size| (size, size))).into_iter().chain(self.doc_lines(OTHER_SIZE)).collect(),
            Popup::PictureTurn => self.doc_lines(TURNS),
            _ if self.in_text_box() => self.doc_lines(BOXES).into_iter().chain(self.doc_lines(ON_BOX)).collect(),
            _ => self.doc_lines(BOXES),
        }
    }
}
