use crate::color::color;
use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::slide::Slide;
use office_paint::Color;
use std::collections::HashMap;

const VISUALS: [&str; 8] = ["image", "chart", "smartart", "3d", "qr", "icon", "video", "cameo"];
const LEAST_CONTRAST: f64 = 4.5;
const LEAST_SIZE: f64 = 12.0;
const USUAL_SIZE: f64 = 18.0;
const LONGEST_NAME: usize = 30;
const LAST_EARLY_PLACE: usize = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Tip,
}

impl Severity {
    pub const ALL: [(Self, &'static str); 3] = [(Self::Error, "Lỗi"), (Self::Warning, "Cảnh báo"), (Self::Tip, "Mẹo")];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccessRule {
    AltText,
    SlideTitle,
    DuplicateTitle,
    Contrast,
    SmallText,
    TableHeader,
    LinkText,
    ReadingOrder,
    MediaCaption,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccessIssue {
    pub rule: AccessRule,
    pub slide: usize,
    pub element: Option<ElementId>,
    pub values: Vec<String>,
}

impl AccessRule {
    pub fn severity(self) -> Severity {
        match self {
            Self::AltText | Self::SlideTitle => Severity::Error,
            Self::DuplicateTitle | Self::Contrast | Self::TableHeader => Severity::Warning,
            Self::SmallText | Self::LinkText | Self::ReadingOrder | Self::MediaCaption => Severity::Tip,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::AltText => "Thiếu văn bản thay thế",
            Self::SlideTitle => "Trang chiếu thiếu tiêu đề",
            Self::DuplicateTitle => "Tiêu đề trang trùng nhau",
            Self::Contrast => "Màu chữ khó đọc",
            Self::SmallText => "Chữ quá nhỏ",
            Self::TableHeader => "Bảng thiếu hàng tiêu đề",
            Self::LinkText => "Liên kết chưa có mô tả",
            Self::ReadingOrder => "Thứ tự đọc chưa hợp lý",
            Self::MediaCaption => "Âm thanh/video chưa có phụ đề",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::AltText => "\"{0}\" trên trang {1} thiếu văn bản thay thế.",
            Self::SlideTitle => "Trang chiếu {0} chưa có tiêu đề.",
            Self::DuplicateTitle => "Tiêu đề \"{0}\" trùng với trang {1}.",
            Self::Contrast => "Chữ \"{0}\" có độ tương phản {1}:1 (cần ≥ 4,5:1).",
            Self::SmallText => "Chữ \"{0}\" cỡ {1}pt, khó đọc khi trình chiếu.",
            Self::TableHeader => "Bảng trên trang {0} chưa bật hàng tiêu đề.",
            Self::LinkText => "Liên kết trên \"{0}\" chưa có mô tả.",
            Self::ReadingOrder => "Tiêu đề trang {0} không được đọc đầu tiên.",
            Self::MediaCaption => "{0} trên trang {1} chưa có mô tả hoặc phụ đề.",
        }
    }

    pub fn fix(self) -> &'static str {
        match self {
            Self::AltText => "Chọn đối tượng, mở Văn bản thay thế và mô tả nội dung, hoặc đánh dấu là trang trí.",
            Self::SlideTitle => "Thêm hộp tiêu đề hoặc đặt một hộp văn bản làm tiêu đề trang.",
            Self::DuplicateTitle => "Đổi tiêu đề để người dùng trình đọc màn hình phân biệt được các trang.",
            Self::Contrast => "Đổi màu chữ hoặc màu nền để tăng độ tương phản.",
            Self::SmallText => "Tăng cỡ chữ lên ít nhất 12pt.",
            Self::TableHeader => "Bật Dòng tiêu đề trong Kiểu bảng ở tab Thiết kế Bảng.",
            Self::LinkText => "Nhập Mẹo màn hình (ScreenTip) cho liên kết.",
            Self::ReadingOrder => "Chọn tiêu đề, bấm Lớp rồi chọn Xuống dưới cùng để tiêu đề được đọc trước.",
            Self::MediaCaption => "Thêm văn bản thay thế mô tả nội dung đa phương tiện.",
        }
    }
}

fn luminance(color: Color) -> f64 {
    let channel = |value: u8| {
        let share = f64::from(value) / 255.0;
        if share <= 0.03928 { share / 12.92 } else { ((share + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
}

fn contrast(ink: Option<String>, surface: Option<String>) -> Option<f64> {
    let visible = |text: Option<String>| color(&text?).filter(|color| color.alpha > 0).map(luminance);
    let (ink, surface) = (visible(ink)?, visible(surface)?);
    Some((ink.max(surface) + 0.05) / (ink.min(surface) + 0.05))
}

fn has_words(element: &Element, key: &str) -> bool {
    element.fields.text(key).is_some_and(|text| !text.trim().is_empty())
}

fn title_of(slide: &Slide) -> Option<String> {
    slide.elements.iter().filter(|element| element.fields.flag("isTitle")).map(|element| element.text().trim().to_owned()).find(|title| !title.is_empty())
}

fn late_title(slide: &Slide) -> Option<ElementId> {
    let title = slide.elements.iter().find(|element| element.fields.flag("isTitle"))?;
    let mut order: Vec<_> = slide.elements.iter().collect();
    order.sort_by(|one, two| one.stack().total_cmp(&two.stack()));
    let place = order.iter().position(|element| element.id == title.id)?;
    (place > LAST_EARLY_PLACE).then(|| title.id.clone())
}

fn solid_background(slide: &Slide) -> Option<String> {
    slide.fields.get::<Fields>("background").filter(|background| background.text("type").as_deref() == Some("solid"))?.text("value")
}

struct Checked<'a> {
    element: &'a Element,
    kind: String,
    name: String,
    number: String,
    background: Option<&'a str>,
}

impl<'a> Checked<'a> {
    fn new(element: &'a Element, number: &str, background: Option<&'a str>) -> Self {
        let kind = element.fields.text("type").unwrap_or_default();
        let start = || Some(element.text().chars().take(LONGEST_NAME).collect::<String>()).filter(|start| !start.is_empty());
        let name = element.fields.text("name").or_else(start).unwrap_or_else(|| kind.clone());
        Self { element, kind, name, number: number.to_owned(), background }
    }

    fn surface(&self) -> Option<String> {
        let filling = self.element.fields.text("fillType");
        match filling.as_deref() {
            _ if self.element.kind != Kind::Shape => self.background.map(str::to_owned),
            Some("none") => self.background.map(str::to_owned),
            Some("gradient") => None,
            _ => self.element.fields.text("fill"),
        }
    }

    fn words(&self) -> Vec<(AccessRule, Vec<String>)> {
        if !has_words(self.element, "text") {
            return Vec::new();
        }
        let fields = &self.element.fields;
        let faint = contrast(fields.text("color"), self.surface()).filter(|ratio| *ratio < LEAST_CONTRAST);
        let small = Some(fields.number("fontSize").unwrap_or(USUAL_SIZE)).filter(|size| *size < LEAST_SIZE);
        let faint = faint.map(|ratio| (AccessRule::Contrast, vec![self.name.clone(), format!("{ratio:.1}")]));
        faint.into_iter().chain(small.map(|size| (AccessRule::SmallText, vec![self.name.clone(), size.to_string()]))).collect()
    }

    fn issues(&self) -> Vec<(AccessRule, Vec<String>)> {
        let fields = &self.element.fields;
        let (name, number) = (|| self.name.clone(), || self.number.clone());
        let mut found = Vec::new();
        if VISUALS.contains(&self.kind.as_str()) && !fields.flag("decorative") && !has_words(self.element, "altText") && !has_words(self.element, "alt") {
            found.push((AccessRule::AltText, vec![name(), number()]));
        }
        found.extend(self.words());
        if self.kind == "table" && fields.get::<bool>("tableHeaderRow") == Some(false) {
            found.push((AccessRule::TableHeader, vec![number()]));
        }
        let link = fields.get::<Fields>("link").filter(|link| link.text("kind").as_deref() == Some("url"));
        if link.is_some_and(|link| link.text("tooltip").is_none_or(|tip| tip.trim().is_empty())) && !has_words(self.element, "text") {
            found.push((AccessRule::LinkText, vec![name()]));
        }
        let media = [("video", "Video"), ("audio", "Âm thanh")].into_iter().find(|(kind, _)| *kind == self.kind);
        if let Some((_, label)) = media.filter(|_| !has_words(self.element, "altText")) {
            found.push((AccessRule::MediaCaption, vec![label.to_owned(), number()]));
        }
        found
    }
}

impl Document {
    pub fn access_issues(&self) -> Vec<AccessIssue> {
        let mut titles: HashMap<String, usize> = HashMap::new();
        self.slides.iter().enumerate().flat_map(|(index, slide)| slide_issues(slide, index, &mut titles)).collect()
    }

    pub fn describe(&mut self, slide: usize, id: &ElementId, (words, is_decorative): (&str, bool)) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| {
            for key in ["altText", "alt"].into_iter().filter(|key| *key == "altText" || element.kind == Kind::Image) {
                if !words.is_empty() || fields.raw(key).is_some() {
                    fields.set(key, words)?;
                }
            }
            if is_decorative || fields.raw("decorative").is_some() {
                fields.set("decorative", &is_decorative)?;
            }
            Ok(())
        })
    }
}

fn slide_issues(slide: &Slide, index: usize, titles: &mut HashMap<String, usize>) -> Vec<AccessIssue> {
    let number = (index + 1).to_string();
    let issue = |rule: AccessRule, element: Option<&ElementId>, values: Vec<String>| AccessIssue { rule, slide: index, element: element.cloned(), values };
    let mut found = Vec::new();
    match title_of(slide) {
        None => found.push(issue(AccessRule::SlideTitle, None, vec![number.clone()])),
        Some(title) => match titles.get(&title.to_lowercase()) {
            Some(first) => found.push(issue(AccessRule::DuplicateTitle, None, vec![title, (first + 1).to_string()])),
            None => _ = titles.insert(title.to_lowercase(), index),
        },
    }
    if let Some(title) = late_title(slide) {
        found.push(issue(AccessRule::ReadingOrder, Some(&title), vec![number.clone()]));
    }
    let background = solid_background(slide);
    for element in &slide.elements {
        let checked = Checked::new(element, &number, background.as_deref());
        found.extend(checked.issues().into_iter().map(|(rule, values)| issue(rule, Some(&element.id), values)));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{ids, open, single, text_of};

    fn found(elements: &str) -> Vec<(AccessRule, Option<String>, Vec<String>)> {
        open(&single(elements)).access_issues().into_iter().map(|issue| (issue.rule, issue.element.map(|id| id.to_string()), issue.values)).collect()
    }

    fn rules(elements: &str) -> Vec<AccessRule> {
        found(elements).into_iter().map(|issue| issue.0).collect()
    }

    const TITLE: &str = r##"{"id":"t","type":"text","x":1,"y":1,"width":50,"height":10,"text":"Kế hoạch","isTitle":true,"color":"#000000","zIndex":1}"##;

    #[test]
    fn a_clear_slide_has_nothing_to_fix() {
        assert_eq!(found(TITLE), Vec::new());
    }

    #[test]
    fn titles_are_missing_repeated_or_read_late() {
        assert_eq!(rules(r#"{"id":"a","type":"shape","x":1,"y":1,"width":5,"height":5}"#), [AccessRule::SlideTitle]);
        let slide = |id: &str, title: &str| format!(r#"{{"id":"{id}","elements":[{{"id":"t","type":"text","x":1,"y":1,"width":5,"height":5,"text":"{title}","isTitle":true}}]}}"#);
        let deck = open(&format!(r#"{{"presentation":{{"slides":[{},{}]}}}}"#, slide("one", "Kế hoạch"), slide("two", " KẾ HOẠCH ")));
        let issues = deck.access_issues();
        assert_eq!((issues.len(), issues[0].rule, issues[0].slide, issues[0].values.clone()), (1, AccessRule::DuplicateTitle, 1, vec!["KẾ HOẠCH".to_owned(), "1".to_owned()]));
        let shape = |id: &str| format!(r#"{{"id":"{id}","type":"shape","x":1,"y":1,"width":5,"height":5,"zIndex":0}}"#);
        assert_eq!(rules(&[shape("a"), TITLE.to_owned()].join(",")), []);
        assert_eq!(rules(&[shape("a"), shape("b"), TITLE.to_owned()].join(",")), [AccessRule::ReadingOrder]);
    }

    #[test]
    fn pictures_and_media_need_words_unless_they_decorate() {
        let picture = |more: &str| format!(r#"{TITLE},{{"id":"p","type":"image","x":1,"y":1,"width":5,"height":5,"src":""{more}}}"#);
        assert_eq!(found(&picture("")), [(AccessRule::AltText, Some("p".to_owned()), vec!["image".to_owned(), "1".to_owned()])]);
        for more in [r#","altText":"Ảnh nhóm""#, r#","alt":"Ảnh nhóm""#, r#","decorative":true"#] {
            assert_eq!(rules(&picture(more)), [], "{more}");
        }
        assert_eq!(rules(&format!(r#"{TITLE},{{"id":"v","type":"video","x":1,"y":1,"width":5,"height":5}}"#)), [AccessRule::AltText, AccessRule::MediaCaption]);
    }

    #[test]
    fn faint_and_small_words_are_measured_on_what_lies_behind_them() {
        let text = |more: &str| format!(r#"{TITLE},{{"id":"w","x":1,"y":1,"width":5,"height":5,"text":"Ghi chú",{more}}}"#);
        assert_eq!(found(&text(r##""type":"text","color":"#999999""##)), [(AccessRule::Contrast, Some("w".to_owned()), vec!["Ghi chú".to_owned(), "2.8".to_owned()])]);
        assert_eq!(rules(&text(r##""type":"shape","color":"#FFFFFF","fill":"#000000""##)), []);
        assert_eq!(rules(&text(r##""type":"shape","color":"#FFFFFF","fill":"#000000","fillType":"none""##)), [AccessRule::Contrast]);
        assert_eq!(rules(&text(r##""type":"shape","color":"#FFFFFF","fillType":"gradient""##)), []);
        assert_eq!(found(&text(r#""type":"text","fontSize":10.5"#)), [(AccessRule::SmallText, Some("w".to_owned()), vec!["Ghi chú".to_owned(), "10.5".to_owned()])]);
    }

    #[test]
    fn tables_and_links_are_checked() {
        let with = |more: &str| rules(&format!(r#"{TITLE},{{"id":"x","x":1,"y":1,"width":5,"height":5,{more}}}"#));
        assert_eq!(with(r#""type":"table","tableHeaderRow":false"#), [AccessRule::TableHeader]);
        assert_eq!(with(r#""type":"table""#), []);
        assert_eq!(with(r#""type":"shape","link":{"kind":"url","url":"https://example.com"}"#), [AccessRule::LinkText]);
        assert_eq!(with(r#""type":"shape","link":{"kind":"url","url":"https://example.com","tooltip":"Mở"}"#), []);
    }

    #[test]
    fn describing_a_picture_clears_its_issue_undoes_and_is_kept() {
        let mut document = open(&single(&format!(r#"{TITLE},{{"id":"p","type":"image","x":1,"y":1,"width":5,"height":5,"src":"","extra":[1.50]}}"#)));
        let picture = ids(&["p"]).remove(0);
        document.describe(0, &picture, ("Ảnh nhóm dự án", false)).unwrap();
        assert!(document.access_issues().is_empty());
        let saved = open(&text_of(&document));
        assert_eq!(saved.element(0, "p").unwrap().fields.text("alt").as_deref(), Some("Ảnh nhóm dự án"));
        assert!(text_of(&document).contains("[1.50]"));
        document.undo();
        assert_eq!(document.access_issues().len(), 1);
        document.describe(0, &picture, ("", true)).unwrap();
        assert!(document.access_issues().is_empty());
        assert!(document.element(0, "p").unwrap().fields.raw("altText").is_none());
    }
}
