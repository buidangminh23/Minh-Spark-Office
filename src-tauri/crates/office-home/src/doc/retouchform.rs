use super::page::picked;
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::FormField;
use office_doc::{retouched, Picture, Retouch, MOST_CROP};
use serde_json::{json, Value};
use std::sync::Arc;

const TURNS: [(&str, &str); 4] = [("Không xoay", "0"), ("Phải 90°", "1"), ("180°", "2"), ("Trái 90°", "3")];
const FLIPS: [(&str, &str); 4] = [("Không lật", ""), ("Lật ngang", "h"), ("Lật dọc", "v"), ("Cả hai", "hv")];
const MOST_TONE: f64 = 200.0;
const WHOLE: f64 = 100.0;
const MOST_BLUR: f64 = 10.0;
pub(super) const NOT_READ: &str = "Không đọc được ảnh này để sửa. Ảnh từ trang web khác có thể bị chặn, hãy tải ảnh lên từ máy.";

fn numbers<const COUNT: usize>(field: &FormField, most: f64) -> Option<[f64; COUNT]> {
    let parsed: Option<Vec<f64>> = field.value.split([',', ';']).map(|part| part.trim().trim_end_matches('%').parse().ok()).collect();
    let numbers: [f64; COUNT] = parsed?.try_into().ok()?;
    numbers.iter().all(|number| (0.0..=most).contains(number)).then_some(numbers)
}

fn retouch(fields: &[FormField]) -> Result<Retouch, &'static str> {
    let flips = picked(&fields[1], &FLIPS);
    let crop = numbers(&fields[2], MOST_CROP).ok_or("Cắt ảnh: nhập bốn số từ 0 đến 45, cách nhau bằng dấu phẩy.")?;
    let [brightness, contrast, saturation] = numbers(&fields[3], MOST_TONE).ok_or("Độ sáng, tương phản, bão hoà: nhập ba số từ 0 đến 200, cách nhau bằng dấu phẩy.")?;
    let [gray, sepia] = numbers(&fields[4], WHOLE).ok_or("Đen trắng, nâu cổ: nhập hai số từ 0 đến 100, cách nhau bằng dấu phẩy.")?;
    let [blur] = numbers(&fields[5], MOST_BLUR).ok_or("Làm mờ phải từ 0 đến 10.")?;
    let share = |percent: f64| (percent / WHOLE) as f32;
    Ok(Retouch {
        quarters: picked(&fields[0], &TURNS).parse().unwrap_or_default(),
        flips: (flips.contains('h'), flips.contains('v')),
        crop,
        brightness: share(brightness),
        contrast: share(contrast),
        saturation: share(saturation),
        gray: share(gray),
        sepia: share(sepia),
        blur: blur as f32,
    })
}

fn original(picture: &Picture) -> Option<String> {
    picture.attrs.text("originalSrc").filter(|source| !source.is_empty())
}

impl App {
    pub(super) fn picked_doc_picture(&self) -> Option<Arc<Picture>> {
        self.with_writing(|writing| writing.document.picked_picture()).flatten()
    }

    pub(super) fn ask_doc_retouch(&self) {
        self.ask_form(Form {
            title: "Sửa ảnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.page_choice("Xoay", &TURNS, "0"),
                self.page_choice("Lật", &FLIPS, ""),
                text_field("Cắt ảnh: trái, phải, trên, dưới (%)", "0, 0, 0, 0"),
                text_field("Độ sáng, tương phản, bão hoà (%)", "100, 100, 100"),
                text_field("Đen trắng, nâu cổ (%)", "0, 0"),
                text_field("Làm mờ (px)", "0"),
            ],
            submit: Box::new(|app, fields| {
                let retouch = retouch(fields).map_err(|fault| app.text.t(fault))?;
                Ok(Box::new(move |app| if retouch != Retouch::default() { app.retouch_doc_picture(retouch) }))
            }),
        });
    }

    fn retouch_doc_picture(&self, retouch: Retouch) {
        let Some(picture) = self.picked_doc_picture() else { return };
        let read = picture.clone();
        self.in_background(
            move |_| retouched(read.source()?, &retouch),
            move |app, source| {
                let Some(source) = source else { return app.fail(NOT_READ) };
                if app.picked_doc_picture().is_some_and(|now| Arc::ptr_eq(&now, &picture)) {
                    let mut changes = json!({"src": source, "originalSrc": original(&picture).or_else(|| picture.attrs.text("src"))});
                    if retouch.reshapes() {
                        changes["height"] = Value::Null;
                    }
                    app.patch_doc_picture(changes);
                }
            },
        );
    }

    pub(super) fn reset_doc_picture(&self) {
        let Some(picture) = self.picked_doc_picture() else { return };
        let original = original(&picture);
        let mut changes = json!({"originalSrc": null, "frame": null});
        if let Some(source) = &original {
            changes["src"] = source.as_str().into();
        }
        self.patch_doc_picture(changes);
        self.tell(&self.text.t(if original.is_some() { "Đã đặt lại ảnh gốc" } else { "Đã bỏ kiểu ảnh. Ảnh chưa qua chỉnh sửa nào khác" }));
    }
}
