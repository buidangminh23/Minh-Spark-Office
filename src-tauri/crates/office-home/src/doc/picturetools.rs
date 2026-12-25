use super::page::{picked, whole};
use super::retouchform::NOT_READ;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule, Title};
use crate::desk::{text_field, Form};
use crate::{Act, Popup, PopupRow};
use office_doc::{touched, Effect, Found, Picture, Rest, Target, Touch, TouchFault};
use serde_json::{json, Value};

const USUAL_TOLERANCE: &str = "18";
const MOST_TOLERANCE: f64 = 60.0;
const USUAL_FADE: &str = "30";
const MOST_FADE: f64 = 95.0;
const MOST_TURN: f64 = 360.0;
const WHOLE: f64 = 100.0;
const KILOBYTE: f64 = 1024.0;
const BASE64_SHARE: f64 = 0.75;
const LISTED: usize = 200;
const TARGETS: [(&str, &str); 3] = [("Email, gọn nhất (cạnh dài 1024 px)", "1024"), ("Web và màn hình (cạnh dài 1600 px)", "1600"), ("In ấn (cạnh dài 2400 px)", "2400")];
const USUAL_TARGET: &str = "1600";
const EFFECTS: [(&str, &str, Effect); 8] = [
    ("Phác thảo bút chì", "pencil", Effect::Pencil),
    ("Than chì", "charcoal", Effect::Charcoal),
    ("Áp phích", "poster", Effect::Poster),
    ("Ghép mảnh", "mosaic", Effect::Mosaic),
    ("Chạm nổi", "emboss", Effect::Emboss),
    ("Âm bản", "negative", Effect::Negative),
    ("Phát sáng", "glow", Effect::Glow),
    ("Viền mềm", "soft", Effect::SoftEdges),
];
const PLACES: &[Line] = &[
    Do("Trên, bên trái", Act::DocPicture, "place=start,start"),
    Do("Trên, ở giữa", Act::DocPicture, "place=middle,start"),
    Do("Trên, bên phải", Act::DocPicture, "place=end,start"),
    Rule,
    Do("Giữa trang, bên trái", Act::DocPicture, "place=start,middle"),
    Do("Giữa trang", Act::DocPicture, "place=middle,middle"),
    Do("Giữa trang, bên phải", Act::DocPicture, "place=end,middle"),
    Rule,
    Do("Dưới, bên trái", Act::DocPicture, "place=start,end"),
    Do("Dưới, ở giữa", Act::DocPicture, "place=middle,end"),
    Do("Dưới, bên phải", Act::DocPicture, "place=end,end"),
];
const ORDERS: &[Line] = &[
    Do("Đưa lên một lớp", Act::DocPicture, "order=up"),
    Do("Đưa xuống một lớp", Act::DocPicture, "order=down"),
    Do("Đưa lên trên cùng", Act::DocPicture, "order=top"),
    Do("Đưa xuống dưới cùng", Act::DocPicture, "order=bottom"),
    Rule,
    Do("Đưa lên trước chữ", Act::DocPicture, "wrap=front"),
    Do("Đưa xuống sau chữ", Act::DocPicture, "wrap=behind"),
    Rule,
    Do("Bỏ nhóm", Act::DocPicture, "ungroup"),
];
const PIXELS: &[Line] = &[Do("Xoá nền ảnh", Act::DocPicture, "backdrop"), Do("Độ trong suốt", Act::DocPicture, "fade"), Do("Nén ảnh", Act::DocPicture, "shrink"), Rule, Title("Hiệu ứng nghệ thuật")];

fn is_over(wrap: &str) -> bool {
    matches!(wrap, "front" | "behind")
}

fn rest(name: &str) -> Option<Rest> {
    match name {
        "start" => Some(Rest::Start),
        "middle" => Some(Rest::Middle),
        "end" => Some(Rest::End),
        _ => None,
    }
}

fn fault_text(fault: TouchFault) -> &'static str {
    match fault {
        TouchFault::Unreadable => NOT_READ,
        TouchFault::NoBackdrop => "Không tìm thấy vùng nền liền mạch quanh mép ảnh",
        TouchFault::AlreadySmall => "Ảnh đã gọn sẵn, nén thêm không nhỏ hơn",
    }
}

fn weight(source: &str) -> String {
    let kilobytes = source.len() as f64 * BASE64_SHARE / KILOBYTE;
    let (size, unit) = if kilobytes >= KILOBYTE { (kilobytes / KILOBYTE, "MB") } else { (kilobytes, "KB") };
    format!("{size:.1} {unit}").replace('.', ",")
}

fn named(found: &Found, index: usize, usual: &str) -> String {
    let words = |key: &str| found.picture.attrs.text(key).map(|text| text.trim().to_owned()).filter(|text| !text.is_empty());
    format!("{}. {}", index + 1, words("alt").unwrap_or_else(|| usual.to_owned()))
}

fn changes_after(picture: &Picture, touch: Touch, source: &str) -> Value {
    if matches!(touch, Touch::Shrink(_)) {
        return json!({"src": source, "originalSrc": null});
    }
    let original = picture.attrs.text("originalSrc").filter(|source| !source.is_empty());
    json!({"src": source, "originalSrc": original.or_else(|| picture.attrs.text("src"))})
}

impl App {
    pub(super) fn doc_picture_tool(&self, key: &str, wanted: &str) -> bool {
        match key {
            "place" => self.place_doc_picture(wanted),
            "order" => self.order_doc_picture(wanted),
            "wrap" if is_over(wanted) => self.settle_doc_picture(json!({"wrap": wanted, "align": "inline"}), Target::default()),
            "ungroup" => self.ungroup_doc_picture(),
            "angle" => self.ask_doc_picture_angle(),
            "backdrop" => self.ask_doc_backdrop(),
            "fade" => self.ask_doc_fade(),
            "shrink" => self.ask_doc_shrink(),
            "effect" => {
                if let Some((_, _, effect)) = EFFECTS.iter().find(|(_, id, _)| *id == wanted) {
                    self.touch_doc_picture(Touch::Effect(*effect));
                }
            }
            _ => return false,
        }
        true
    }

    pub(super) fn picture_tool_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::PicturePlace => self.doc_lines(PLACES),
            Popup::PictureOrder => self.doc_lines(ORDERS),
            Popup::PictureList => self.doc_picture_list(),
            _ => {
                let effects = EFFECTS.iter().map(|(label, id, _)| choice(&self.text.t(label), Act::DocPicture, &format!("effect={id}"), false));
                self.doc_lines(PIXELS).into_iter().chain(effects).collect()
            }
        }
    }

    fn doc_picture_list(&self) -> Vec<PopupRow> {
        let usual = self.text.t("Hình ảnh");
        let rows = self.with_writing(|writing| {
            let picked = writing.document.picked_picture();
            let is_picked = |found: &Found| picked.as_ref().is_some_and(|picked| std::sync::Arc::ptr_eq(picked, &found.picture));
            let found = writing.document.all_pictures();
            found.iter().take(LISTED).enumerate().map(|(index, found)| choice(&named(found, index, &usual), Act::DocPicture, &format!("pick={index}"), is_picked(found))).collect::<Vec<_>>()
        });
        rows.filter(|rows| !rows.is_empty()).unwrap_or_else(|| self.doc_lines(&[Title("Tài liệu chưa có ảnh")]))
    }

    pub(super) fn pick_doc_picture(&self, wanted: &str) {
        let Ok(index) = wanted.parse::<usize>() else { return };
        self.look_at_doc(|writing, fonts| {
            if let Some(found) = writing.document.all_pictures().get(index) {
                writing.document.pick_picture(found);
                writing.view.reveal(&writing.document, fonts);
            }
        });
    }

    pub(super) fn doc_picture_wrap(&self) -> Option<String> {
        let wrap = self.doc_picture_attr("wrap")?.as_str().map(str::to_owned);
        wrap.filter(|wrap| !wrap.is_empty() && wrap != "inline")
    }

    fn order_doc_picture(&self, wanted: &str) {
        let depth = self.with_writing(|writing| writing.document.next_depth(matches!(wanted, "up" | "top"), matches!(wanted, "top" | "bottom"))).flatten();
        let mut changes = json!({"zIndex": depth});
        if self.doc_picture_wrap().is_none_or(|wrap| wrap == "topBottom") {
            (changes["wrap"], changes["align"]) = ("front".into(), "inline".into());
        }
        self.settle_doc_picture(changes, Target::default());
    }

    fn place_doc_picture(&self, wanted: &str) {
        let (across, down) = wanted.split_once(',').unwrap_or_default();
        let target = Target { across: rest(across), down: rest(down) };
        let wrap = self.doc_picture_wrap();
        let wrap = match wrap {
            Some(wrap) if is_over(&wrap) => wrap,
            _ if target.across == Some(Rest::Middle) => "front".to_owned(),
            Some(wrap) if wrap != "topBottom" => wrap,
            _ => "square".to_owned(),
        };
        let align = match target.across {
            _ if is_over(&wrap) => "inline",
            Some(Rest::End) => "right",
            _ => "left",
        };
        self.settle_doc_picture(json!({"wrap": wrap, "align": align, "position": null, "offsetX": 0, "offsetY": 0}), target);
    }

    fn settle_doc_picture(&self, changes: Value, target: Target) {
        let Value::Object(changes) = changes else { return };
        if self.docs().get_reading() {
            return;
        }
        self.with_page(|writing, fonts| writing.view.lay_picture(&mut writing.document, fonts, (&changes, target)));
        self.touched();
    }

    pub(super) fn group_doc_pictures(&self) {
        let found = self.with_writing(|writing| writing.document.pictures_in_selection()).unwrap_or_default();
        if found.len() < 2 {
            return self.fail("Bôi đen vùng có từ hai ảnh trở lên rồi bấm Nhóm ảnh.");
        }
        let drawn = self.with_page(|writing, fonts| writing.view.grouped(&writing.document, fonts, &found)).flatten();
        let Some((source, width)) = drawn else { return self.fail("Không vẽ được nhóm ảnh này.") };
        self.change_doc(|document| document.group_pictures(&found, (&source, width)));
        self.tell(&self.text.fill("Đã nhóm {0} ảnh", &[&found.len().to_string()]));
    }

    fn ungroup_doc_picture(&self) {
        if self.doc_picture_attr("groupItems").is_none_or(|items| items.as_array().is_none_or(Vec::is_empty)) {
            return self.fail("Ảnh này không phải là nhóm ảnh.");
        }
        self.change_doc(|document| {
            document.ungroup_picture();
        });
    }

    fn touch_doc_picture(&self, touch: Touch) {
        let Some(picture) = self.picked_doc_picture() else { return };
        let read = picture.clone();
        self.in_background(
            move |_| touched(read.source().unwrap_or_default(), touch),
            move |app, source| {
                let source = match source {
                    Ok(source) => source,
                    Err(TouchFault::AlreadySmall) => return app.tell(&app.text.t(fault_text(TouchFault::AlreadySmall))),
                    Err(fault) => return app.fail(fault_text(fault)),
                };
                if app.picked_doc_picture().is_none_or(|now| !std::sync::Arc::ptr_eq(&now, &picture)) {
                    return;
                }
                app.patch_doc_picture(changes_after(&picture, touch, &source));
                match touch {
                    Touch::NoBackdrop(_) => app.tell(&app.text.t("Đã xoá nền. Bấm Đặt lại ảnh nếu muốn lấy lại ảnh gốc")),
                    Touch::Shrink(_) => app.tell(&app.text.fill("Đã nén ảnh: {0} còn {1}", &[&weight(picture.source().unwrap_or_default()), &weight(&source)])),
                    _ => {}
                }
            },
        );
    }

    fn ask_doc_backdrop(&self) {
        self.ask_form(Form {
            title: "Xoá nền ảnh".into(),
            text: String::new(),
            agree: "Xoá nền",
            fields: vec![text_field("Độ khớp màu nền (1 đến 60)", USUAL_TOLERANCE)],
            submit: Box::new(|app, fields| {
                let Some(tolerance) = whole(&fields[0], MOST_TOLERANCE).filter(|tolerance| *tolerance >= 1.0) else { return Err(app.text.t("Độ khớp màu nền phải từ 1 đến 60.")) };
                Ok(Box::new(move |app| app.touch_doc_picture(Touch::NoBackdrop(tolerance as f32))))
            }),
        });
    }

    fn ask_doc_fade(&self) {
        self.ask_form(Form {
            title: "Độ trong suốt của ảnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Độ trong suốt (%)", USUAL_FADE)],
            submit: Box::new(|app, fields| {
                let Some(fade) = whole(&fields[0], MOST_FADE) else { return Err(app.text.t("Độ trong suốt phải từ 1 đến 95.")) };
                Ok(Box::new(move |app| app.touch_doc_picture(Touch::Fade((fade / WHOLE) as f32))))
            }),
        });
    }

    fn ask_doc_shrink(&self) {
        self.ask_form(Form {
            title: "Nén ảnh".into(),
            text: String::new(),
            agree: "Nén",
            fields: vec![self.page_choice("Dùng cho", &TARGETS, USUAL_TARGET)],
            submit: Box::new(|_, fields| {
                let longest = picked(&fields[0], &TARGETS).parse().unwrap_or(1600);
                Ok(Box::new(move |app| app.touch_doc_picture(Touch::Shrink(longest))))
            }),
        });
    }

    fn ask_doc_picture_angle(&self) {
        let now = self.doc_picture_attr("rotate").and_then(|turn| turn.as_f64()).unwrap_or_default();
        self.ask_form(Form {
            title: "Góc xoay".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Góc xoay (độ)", &now.to_string())],
            submit: Box::new(|app, fields| {
                let angle = fields[0].value.trim().replace(',', ".").parse::<f64>().ok().filter(|angle| angle.abs() <= MOST_TURN);
                let Some(angle) = angle else { return Err(app.text.t("Góc xoay phải từ -360 đến 360.")) };
                Ok(Box::new(move |app| app.patch_doc_picture(json!({"rotate": angle.rem_euclid(MOST_TURN)}))))
            }),
        });
    }
}
