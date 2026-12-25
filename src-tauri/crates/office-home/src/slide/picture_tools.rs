use super::act::{image_type, IMAGE_ENDINGS};
use super::forms::typed;
use super::menus::short;
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{FormField, Popup, PopupRow};
use office_slide::{data_url, PictureChange, ARTISTIC, CROP_RATIOS, MASKS, RECOLORS};

const TONES: [(&str, &str, f64, f64); 5] = [
    ("Độ sáng (-100 đến 100)", "brightness", -100.0, 100.0),
    ("Tương phản (-100 đến 100)", "contrast", -100.0, 100.0),
    ("Độ bão hòa (0 đến 400)", "saturation", 0.0, 400.0),
    ("Nhiệt độ màu (4700 đến 11200)", "temperature", 4700.0, 11200.0),
    ("Độ sắc nét (-100 đến 100)", "sharpness", -100.0, 100.0),
];
const SIDES: [&str; 4] = ["Cắt mép trên (%)", "Cắt mép phải (%)", "Cắt mép dưới (%)", "Cắt mép trái (%)"];
const MOST_CUT: f64 = 90.0;
const LONGEST: usize = 8;

fn number(field: &FormField) -> Option<f64> {
    let text = field.value.trim().replace(',', ".");
    if text.len() > LONGEST { None } else { text.parse::<f64>().ok().filter(|value| value.is_finite()) }
}

impl App {
    pub(super) fn picture_tool(&self, name: &str, given: &str) -> bool {
        let index = || given.parse::<usize>().unwrap_or(usize::MAX);
        match name {
            "recolor" => RECOLORS.get(index()).into_iter().for_each(|(_, tones)| self.change_picture(&PictureChange::Recolor(tones))),
            "artistic" => ARTISTIC.get(index()).into_iter().for_each(|(id, _)| self.change_picture(&PictureChange::Artistic(id))),
            "crop-to" => CROP_RATIOS.get(index()).into_iter().for_each(|(_, wide, tall)| self.change_picture(&PictureChange::CropTo(wide / tall))),
            "mask" => MASKS.get(index()).into_iter().for_each(|(id, _)| self.change_picture(&PictureChange::Mask(id))),
            "uncrop" => self.change_picture(&PictureChange::Crop([0.0; 4])),
            "crop" => self.ask_picture_crop(),
            "tones" => self.ask_tones(),
            "picture-reset" => self.change_picture(&PictureChange::Reset),
            "picture-source" => self.pick_then("PNG, JPG, WebP, GIF", &IMAGE_ENDINGS, false, |app, files| {
                for (name, bytes) in files {
                    app.swap_picture(&name, &bytes);
                }
            }),
            _ => return false,
        }
        true
    }

    fn change_picture(&self, change: &PictureChange) {
        self.on_picked(|deck, slide, ids| deck.document.change_picture(slide, ids, change));
    }

    pub(super) fn swap_picture(&self, name: &str, bytes: &[u8]) {
        let Some(kind) = image_type(bytes) else { return self.fail(&self.text.fill("\"{0}\" không phải tệp ảnh đọc được.", &[name])) };
        self.change_picture(&PictureChange::Source(data_url(kind, bytes)));
    }

    pub(super) fn picture_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let listed = |name: &'static str, labels: Vec<&'static str>| labels.into_iter().enumerate().map(|(index, label)| tool_row(&self.text.t(label), &format!("{name}:{index}"), false)).collect::<Vec<_>>();
        match popup {
            Popup::SlidePicture => {
                let first = self.lines(&[tool("Hiệu chỉnh…", "tones"), tool("Đặt lại ảnh", "picture-reset")]);
                let recolors = listed("recolor", RECOLORS.iter().map(|(label, _)| *label).collect());
                let artistic = listed("artistic", ARTISTIC.iter().map(|(_, label)| *label).collect());
                [first, vec![heading(self.text.t("Đổi màu"))], recolors, vec![heading(self.text.t("Hiệu ứng nghệ thuật"))], artistic].concat()
            }
            Popup::SlideCrop => {
                let first = self.lines(&[tool("Cắt theo mép…", "crop"), tool("Bỏ cắt", "uncrop")]);
                let ratios = listed("crop-to", CROP_RATIOS.iter().map(|(label, _, _)| *label).collect());
                let masks = listed("mask", MASKS.iter().map(|(_, label)| *label).collect());
                [first, vec![heading(self.text.t("Cắt theo tỉ lệ"))], ratios, vec![heading(self.text.t("Cắt theo hình"))], masks, self.lines(&[Line::Rule, tool("Đặt lại ảnh", "picture-reset")])].concat()
            }
            _ => Vec::new(),
        }
    }

    fn ask_tones(&self) {
        let now = self.with_deck(|deck| deck.view.selection().first().map(|id| TONES.map(|(_, key, _, _)| deck.document.tone_of(deck.view.slide(), id, key)))).flatten();
        let Some(now) = now else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        self.ask_form(Form {
            title: "Hiệu chỉnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: TONES.iter().zip(now).map(|((label, _, _, _), value)| text_field(label, &short(value))).collect(),
            submit: Box::new(move |app, fields| {
                let values: Vec<f64> = fields.iter().filter_map(number).collect();
                if values.len() != TONES.len() || values.iter().zip(TONES).any(|(value, (_, _, least, most))| !(least..=most).contains(value)) {
                    return Err(app.text.t("Nhập số trong khoảng ghi ở mỗi ô."));
                }
                Ok(Box::new(move |app| {
                    app.on_picked(|deck, slide, ids| deck.document.change_pictures(slide, ids, &TONES.iter().zip(values).map(|((_, key, _, _), value)| PictureChange::Tone(key, value)).collect::<Vec<_>>()));
                }))
            }),
        });
    }

    fn ask_picture_crop(&self) {
        let now = self.with_deck(|deck| deck.view.selection().first().map(|id| deck.document.crop_of(deck.view.slide(), id))).flatten();
        let Some(now) = now else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        self.ask_form(Form {
            title: "Cắt hình".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: SIDES.iter().zip(now).map(|(label, value)| text_field(label, &short(value))).collect(),
            submit: Box::new(|app, fields| {
                let values: Vec<f64> = fields.iter().filter_map(|field| typed(&field.value)).filter(|value| (0.0..=MOST_CUT).contains(value)).collect();
                let [top, right, bottom, left] = values[..] else { return Err(app.text.t("Nhập số từ 0 đến 90 vào mọi ô.")) };
                if top + bottom > MOST_CUT || left + right > MOST_CUT {
                    return Err(app.text.t("Hai mép đối nhau cộng lại không được quá 90%."));
                }
                Ok(Box::new(move |app| app.change_picture(&PictureChange::Crop([top, right, bottom, left]))))
            }),
        });
    }
}
