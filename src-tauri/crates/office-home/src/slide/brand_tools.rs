use super::act::{image_type, IMAGE_ENDINGS};
use super::forms::typed;
use super::menus::short;
use super::tools::tool_row;
use crate::app::App;
use crate::desk::{choice_field, text_field, Form};
use crate::{FormField, Popup, PopupRow};
use office_paint::Color;
use office_slide::{compressed, css, data_url, logo_colors, size_text, without_backdrop, ElementId, Mark, Watermark};
use std::collections::HashMap;

const MARK_FONTS: [&str; 8] = ["Arial", "Times New Roman", "Calibri", "Tahoma", "Verdana", "Segoe UI", "Georgia", "Courier New"];
const MARK_ENDINGS: [&str; 4] = ["png", "jpg", "jpeg", "gif"];
const SIZES: std::ops::RangeInclusive<f64> = 8.0..=400.0;
const PERCENTS: std::ops::RangeInclusive<f64> = 2.0..=100.0;
const TEXT_TO_BYTES: f64 = 0.75;
const WHOLE: f64 = 100.0;
const RESOLUTIONS: [(&str, u32); 4] = [("Chất lượng cao", 2560), ("In ấn", 1600), ("Trang web", 1280), ("Email", 800)];
const USUAL_RESOLUTION: i32 = 1;
const UNREADABLE: &str = "Không đọc được ảnh này. Hãy thử ảnh khác.";
const PICK_PICTURE: &str = "Chọn một ảnh trên trang chiếu trước.";

struct Pictures {
    slide: usize,
    only: Option<Vec<ElementId>>,
    keeps_original: bool,
}

fn chosen(field: &FormField) -> usize {
    usize::try_from(field.picked).unwrap_or_default()
}

fn worked_out(sources: Vec<String>, work: impl Fn(&str) -> Option<String>) -> HashMap<String, String> {
    sources.into_iter().filter_map(|source| work(&source).map(|fresh| (source, fresh))).collect()
}

fn saving(swaps: &HashMap<String, String>) -> (f64, f64) {
    swaps.iter().fold((0.0, 0.0), |(before, after), (source, fresh)| (before + source.len() as f64 * TEXT_TO_BYTES, after + fresh.len() as f64 * TEXT_TO_BYTES))
}

impl App {
    pub(super) fn brand_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("watermark", "text") => self.ask_text_mark(),
            ("watermark", "picture") => self.ask_picture_mark(),
            ("watermark", _) => self.restyle_deck(|deck, _| deck.document.set_watermark(None)),
            ("logo-colors", _) => self.pick_then("PNG, JPG, WebP, GIF", &IMAGE_ENDINGS, false, |app, files| {
                for (_, bytes) in files {
                    app.take_logo(&bytes);
                }
            }),
            ("clear-backdrop", _) => self.clear_backdrop(),
            ("compress", _) => self.ask_compress(),
            ("album", _) => self.pick_then("PNG, JPG, WebP, GIF", &IMAGE_ENDINGS, true, |app, files| app.add_album(&files)),
            _ => return false,
        }
        true
    }

    pub(super) fn brand_rows(&self, popup: Popup) -> Vec<PopupRow> {
        if popup != Popup::SlideWatermark {
            return Vec::new();
        }
        let now = self.watermark();
        let rows = [("Không có hình mờ", "watermark:none", now.is_none()), ("Hình mờ chữ…", "watermark:text", now.as_ref().is_some_and(|now| matches!(now.mark, Mark::Text(_)))), ("Hình mờ ảnh…", "watermark:picture", now.as_ref().is_some_and(|now| matches!(now.mark, Mark::Picture(_))))];
        rows.iter().map(|(label, value, on)| tool_row(&self.text.t(label), value, *on)).collect()
    }

    fn watermark(&self) -> Option<Watermark> {
        self.with_deck(|deck| deck.document.watermark()).flatten()
    }

    fn mark_look(&self, now: &Watermark) -> [FormField; 2] {
        let layout = choice_field("Bố cục", vec![self.text.t("Chéo").into(), self.text.t("Ngang").into()]);
        [text_field("Độ đậm (2 đến 100%)", &short(now.opacity * WHOLE)), FormField { picked: i32::from(now.is_level), ..layout }]
    }

    fn read_look(&self, fields: &[FormField], now: Watermark) -> Result<Watermark, String> {
        let opacity = typed(&fields[0].value).filter(|value| PERCENTS.contains(value));
        let opacity = opacity.ok_or_else(|| self.text.t("Nhập độ đậm từ 2 đến 100."))? / WHOLE;
        Ok(Watermark { opacity, is_level: fields[1].picked == 1, ..now })
    }

    fn mark_deck(&self, wanted: &Watermark) {
        self.restyle_deck(|deck, _| deck.document.set_watermark(Some(wanted)));
    }

    fn ask_text_mark(&self) {
        let now = self.watermark().filter(|now| matches!(now.mark, Mark::Text(_))).unwrap_or_default();
        let Mark::Text(text) = &now.mark else { return };
        let picked = MARK_FONTS.iter().zip(0..).find(|(font, _)| **font == now.font).map_or(0, |(_, place)| place);
        let words = [
            text_field("Nội dung", text),
            FormField { picked, ..choice_field("Phông", MARK_FONTS.iter().map(|font| (*font).into()).collect()) },
            text_field("Cỡ chữ (px)", &short(now.size)),
            text_field("Màu (dạng #475569)", &css(now.color)),
        ];
        self.ask_form(Form {
            title: "Hình mờ chữ".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: words.into_iter().chain(self.mark_look(&now)).collect(),
            submit: Box::new(move |app, fields| {
                let text = fields[0].value.trim().to_owned();
                if text.is_empty() {
                    return Err(app.text.t("Chưa nhập nội dung hình mờ."));
                }
                let size = typed(&fields[2].value).filter(|size| SIZES.contains(size)).ok_or_else(|| app.text.t("Nhập cỡ chữ từ 8 đến 400."))?;
                let color = Color::parse(fields[3].value.trim()).ok_or_else(|| app.text.t("Nhập màu dạng #RRGGBB, ví dụ #475569."))?;
                let words = Watermark { mark: Mark::Text(text), color, size, font: MARK_FONTS[chosen(&fields[1])].to_owned(), ..now.clone() };
                let wanted = app.read_look(&fields[4..], words)?;
                Ok(Box::new(move |app| app.mark_deck(&wanted)))
            }),
        });
    }

    fn ask_picture_mark(&self) {
        let current = self.watermark();
        let has_picture = current.as_ref().is_some_and(|now| matches!(now.mark, Mark::Picture(_)));
        let now = current.unwrap_or_default();
        let source = has_picture.then(|| choice_field("Ảnh", vec![self.text.t("Giữ ảnh hiện tại").into(), self.text.t("Chọn ảnh khác").into()]));
        self.ask_form(Form {
            title: "Hình mờ ảnh".into(),
            text: String::new(),
            agree: if has_picture { "Áp dụng" } else { "Chọn ảnh…" },
            fields: self.mark_look(&now).into_iter().chain(source).collect(),
            submit: Box::new(move |app, fields| {
                let wanted = app.read_look(fields, now.clone())?;
                let keeps = fields.get(2).is_some_and(|field| field.picked == 0);
                Ok(Box::new(move |app| if keeps { app.mark_deck(&wanted) } else { app.pick_mark(wanted) }))
            }),
        });
    }

    fn pick_mark(&self, look: Watermark) {
        self.pick_then("PNG, JPG, GIF", &MARK_ENDINGS, false, move |app, files| {
            for (_, bytes) in files {
                app.mark_with(&bytes, look.clone());
            }
        });
    }

    pub(super) fn mark_with(&self, bytes: &[u8], look: Watermark) {
        let Some(kind) = image_type(bytes) else { return self.fail(UNREADABLE) };
        self.mark_deck(&Watermark { mark: Mark::Picture(data_url(kind, bytes)), ..look });
    }

    pub(super) fn take_logo(&self, bytes: &[u8]) {
        let Some(kind) = image_type(bytes) else { return self.fail(UNREADABLE) };
        let url = data_url(kind, bytes);
        self.after_work(move || logo_colors(&url), |app, colors| {
            let Some(colors) = colors else { return app.fail("Không tìm được màu nào trong ảnh này.") };
            app.restyle_deck(|deck, slide| deck.document.set_brand(slide, colors.each_ref().map(String::as_str)));
            app.tell("Đã lấy bộ màu từ logo");
        });
    }

    fn after_work<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static, done: impl FnOnce(&App, T) + Send + 'static) {
        let asked = self.desk.current.borrow().clone();
        self.in_background(
            move |_| work(),
            move |app, outcome| {
                if *app.desk.current.borrow() == asked {
                    done(app, outcome);
                }
            },
        );
    }

    fn picked_pictures(&self) -> Option<(usize, Vec<ElementId>)> {
        let picked = self.with_deck(|deck| (deck.view.slide(), deck.picked().iter().filter(|element| element.fields.text("type").as_deref() == Some("image")).map(|element| element.id.clone()).collect::<Vec<_>>()));
        picked.filter(|(_, ids)| !ids.is_empty())
    }

    fn sources_of(&self, pictures: &Pictures) -> Vec<String> {
        self.with_deck(|deck| deck.document.picture_sources(pictures.only.as_deref().map(|ids| (pictures.slide, ids)))).unwrap_or_default()
    }

    fn swap_pictures(&self, pictures: &Pictures, swaps: &HashMap<String, String>) -> usize {
        let mut count = 0;
        self.restyle_deck(|deck, _| {
            count = deck.document.swap_sources(pictures.slide, pictures.only.as_deref(), (swaps, pictures.keeps_original))?;
            Ok(())
        });
        count
    }

    fn clear_backdrop(&self) {
        let Some((slide, ids)) = self.picked_pictures() else { return self.tell(PICK_PICTURE) };
        let pictures = Pictures { slide, only: Some(ids), keeps_original: true };
        let sources = self.sources_of(&pictures);
        self.after_work(
            move || worked_out(sources, without_backdrop),
            move |app, swaps| {
                if app.swap_pictures(&pictures, &swaps) == 0 {
                    return app.fail(UNREADABLE);
                }
                app.tell("Đã xóa nền dựa trên màu ở các góc ảnh");
            },
        );
    }

    fn ask_compress(&self) {
        let picked = self.picked_pictures();
        let scopes = vec![self.text.t("Tất cả ảnh trong bài").into(), self.text.t("Chỉ ảnh đang chọn").into()];
        let sizes = RESOLUTIONS.iter().map(|(label, side)| format!("{} ({side} px)", self.text.t(label)).into()).collect();
        self.ask_form(Form {
            title: "Nén ảnh".into(),
            text: String::new(),
            agree: "Nén",
            fields: vec![FormField { picked: i32::from(picked.is_some()), ..choice_field("Phạm vi", scopes) }, FormField { picked: USUAL_RESOLUTION, ..choice_field("Độ phân giải", sizes) }],
            submit: Box::new(move |app, fields| {
                let longest = RESOLUTIONS[chosen(&fields[1])].1;
                let only = if fields[0].picked == 1 { Some(picked.clone().ok_or_else(|| app.text.t(PICK_PICTURE))?) } else { None };
                Ok(Box::new(move |app| app.compress_pictures(only, longest)))
            }),
        });
    }

    fn compress_pictures(&self, only: Option<(usize, Vec<ElementId>)>, longest: u32) {
        let here = self.with_deck(|deck| deck.view.slide()).unwrap_or_default();
        let (slide, only) = only.map_or((here, None), |(slide, ids)| (slide, Some(ids)));
        let pictures = Pictures { slide, only, keeps_original: false };
        let sources = self.sources_of(&pictures);
        self.after_work(
            move || worked_out(sources, |source| compressed(source, longest)),
            move |app, swaps| {
                let count = app.swap_pictures(&pictures, &swaps);
                if count == 0 {
                    return app.tell("Không có ảnh nào nhỏ đi sau khi nén.");
                }
                let (before, after) = saving(&swaps);
                app.tell(&app.text.fill("Đã nén {0} ảnh: {1} → {2}", &[&count.to_string(), &size_text(before.round()), &size_text(after.round())]));
            },
        );
    }

    pub(super) fn add_album(&self, files: &[(String, Vec<u8>)]) {
        let pictures: Vec<(String, String)> = files.iter().filter_map(|(name, bytes)| image_type(bytes).map(|kind| (name.clone(), data_url(kind, bytes)))).collect();
        if pictures.len() < files.len() || pictures.is_empty() {
            return self.fail(UNREADABLE);
        }
        self.end_text();
        self.place_slide(|deck| deck.document.add_album(deck.view.slide(), &pictures));
        self.tell(&self.text.fill("Đã tạo album {0} ảnh", &[&pictures.len().to_string()]));
    }
}
