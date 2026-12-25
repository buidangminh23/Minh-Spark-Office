use crate::document::Document;
use crate::look::color as parse_color;
use crate::inline::{Inline, Piece};
use crate::marks::MarkKind;
use crate::node::{Kind, Node};
use crate::tree::{Path, Position};
use std::sync::Arc;

const LEAST_CONTRAST: f64 = 4.5;
const LONGEST_SAMPLE: usize = 40;
const VAGUE: [&str; 6] = ["ở đây", "tại đây", "click here", "here", "xem thêm", "read more"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weight {
    Error,
    Warning,
    Tip,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Barrier {
    pub weight: Weight,
    pub title: &'static str,
    pub detail: &'static str,
    pub parts: Vec<String>,
    pub place: Position,
}

fn channel(value: u8) -> f64 {
    let value = f64::from(value) / 255.0;
    if value <= 0.03928 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
}

fn contrast_on_white(color: &str) -> Option<f64> {
    let color = parse_color(color).filter(|_| color.starts_with('#'))?;
    let light = 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
    Some(1.05 / (light + 0.05))
}

#[derive(Default)]
struct Walk {
    found: Vec<Barrier>,
    level: u8,
}

impl Walk {
    fn add(&mut self, weight: Weight, (title, detail): (&'static str, &'static str), parts: Vec<String>, place: Position) {
        self.found.push(Barrier { weight, title, detail, parts, place });
    }

    fn heading(&mut self, node: &Node, path: &Path) {
        let place = Position::new(path.clone(), 0);
        if node.inline().is_none_or(|inline| inline.words().trim().is_empty()) {
            self.add(Weight::Warning, ("Tiêu đề trống", "Tiêu đề không có chữ làm rối khung điều hướng."), Vec::new(), place.clone());
        }
        let level = node.level();
        if self.level > 0 && level > self.level + 1 {
            self.add(Weight::Warning, ("Nhảy cấp tiêu đề (H{0} sang H{1})", "Nên tăng từng cấp một để cấu trúc tài liệu rõ ràng."), vec![self.level.to_string(), level.to_string()], place);
        }
        self.level = level;
    }

    fn inline(&mut self, inline: &Inline, path: &Path) {
        for (range, run) in inline.ranges() {
            let place = Position::new(path.clone(), range.start);
            match &run.piece {
                Piece::Image(picture) if picture.attrs.text("alt").is_none_or(|alt| alt.trim().is_empty()) => {
                    self.add(Weight::Error, ("Ảnh thiếu mô tả", "Người dùng trình đọc màn hình không biết ảnh này nói gì. Chọn ảnh rồi thêm mô tả."), Vec::new(), place);
                }
                Piece::Text => {
                    let text = &inline.text[range];
                    let color = run.marks.attr(MarkKind::TextStyle, "color").filter(|color| contrast_on_white(color).is_some_and(|contrast| contrast < LEAST_CONTRAST));
                    if let Some(color) = color.filter(|_| !text.trim().is_empty()) {
                        let sample: String = text.chars().take(LONGEST_SAMPLE).collect();
                        self.add(Weight::Warning, ("Chữ màu {0} khó đọc trên nền trắng", "“{1}” có độ tương phản dưới 4,5:1."), vec![color, sample], place.clone());
                    }
                    if run.marks.has(MarkKind::Link) && VAGUE.contains(&text.trim().to_lowercase().as_str()) {
                        self.add(Weight::Tip, ("Liên kết chưa rõ nghĩa", "“{0}” không nói liên kết dẫn tới đâu."), vec![text.trim().to_owned()], place);
                    }
                }
                _ => {}
            }
        }
    }

    fn visit(&mut self, node: &Arc<Node>, path: &mut Path) {
        if node.kind == Kind::Heading {
            self.heading(node, path);
        }
        let headed = || node.children().first().and_then(|row| row.children().first()).is_some_and(|cell| cell.kind == Kind::HeaderCell);
        if node.kind == Kind::Table && !headed() {
            self.add(Weight::Warning, ("Bảng thiếu hàng tiêu đề", "Bật Hàng tiêu đề trong tab Bảng để trình đọc màn hình đọc đúng cột."), Vec::new(), Position::new(path.clone(), 0));
        }
        if let Some(inline) = node.inline() {
            return self.inline(inline, path);
        }
        self.all(node.children(), path);
    }

    fn all(&mut self, nodes: &[Arc<Node>], path: &mut Path) {
        for (index, node) in nodes.iter().enumerate() {
            path.push(index);
            self.visit(node, path);
            path.pop();
        }
    }
}

impl Document {
    pub fn barriers(&self) -> Vec<Barrier> {
        let mut walk = Walk::default();
        walk.all(self.blocks(), &mut Path::new());
        walk.found
    }
}

#[cfg(test)]
mod tests {
    use super::{contrast_on_white, Weight};
    use crate::{Document, Opened};
    use serde_json::json;

    fn barriers(html: &str) -> Vec<(Weight, &'static str)> {
        match Document::open(json!({ "kind": "doc", "json": html }).to_string().as_bytes()).unwrap() {
            Opened::Ready(document) => document.barriers().into_iter().map(|barrier| (barrier.weight, barrier.title)).collect(),
            Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
        }
    }

    #[test]
    fn barriers_are_named_where_they_are() {
        assert_eq!(barriers("<h1>A</h1><h3>B</h3>"), [(Weight::Warning, "Nhảy cấp tiêu đề (H{0} sang H{1})")]);
        assert_eq!(barriers("<table><tr><td>a</td></tr></table>"), [(Weight::Warning, "Bảng thiếu hàng tiêu đề")]);
        assert_eq!(barriers("<p><span style=\"color:#ffff00\">vàng</span></p>"), [(Weight::Warning, "Chữ màu {0} khó đọc trên nền trắng")]);
        assert_eq!(barriers("<p><a href=\"https://example.com\">tại đây</a></p>"), [(Weight::Tip, "Liên kết chưa rõ nghĩa")]);
        assert!(barriers("<h1>A</h1><h2>B</h2><table><tr><th>a</th></tr></table><p>chữ</p>").is_empty());
    }

    #[test]
    fn contrast_follows_the_usual_formula() {
        assert!((contrast_on_white("#000000").unwrap() - 21.0).abs() < 0.01);
        assert!((contrast_on_white("#ffffff").unwrap() - 1.0).abs() < 0.01 && contrast_on_white("red").is_none());
    }
}
