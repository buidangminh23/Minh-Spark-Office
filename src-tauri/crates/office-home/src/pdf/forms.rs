use super::words::{problem, size_label};
use crate::app::App;
use crate::desk::{choice_field, text_field, Deed, Form};
use crate::FormField;
use office_pdf::{crop, delete, number_pages, page_ranges, rotate, unique_pages, Margins, NumberFormat, NumberPlace, PageRange, PdfError, Properties, MM_TO_PT};
use slint::SharedString;

const RANGE_HINT: &str = "Nhập trang hoặc dải trang (tệp có {0} trang), ví dụ: 1, 3-5.";
const ANGLES: [(&str, i64); 3] = [("Trái 90°", 270), ("Phải 90°", 90), ("180°", 180)];
const PLACES: [(&str, NumberPlace); 3] = [("Giữa cuối trang", NumberPlace::BottomCenter), ("Góc dưới bên phải", NumberPlace::BottomRight), ("Góc trên bên phải", NumberPlace::TopRight)];

fn picked<T: Copy>(field: &FormField, choices: &[(&str, T)]) -> T {
    let at = usize::try_from(field.picked).unwrap_or_default().min(choices.len() - 1);
    choices[at].1
}

fn millimetres(field: &FormField) -> Option<f32> {
    let text = field.value.trim().replace(',', ".");
    if text.is_empty() { Some(0.0) } else { text.parse().ok().filter(|size: &f32| size.is_finite() && *size >= 0.0) }
}

impl App {
    fn labels<T>(&self, choices: &[(&str, T)]) -> Vec<SharedString> {
        choices.iter().map(|(label, _)| self.text.t(label).into()).collect()
    }

    fn ranges_in(&self, field: &FormField, count: usize) -> Result<Vec<PageRange>, String> {
        page_ranges(&field.value, count).map_err(|error| problem(&self.text, &error))
    }

    pub(super) fn ask_split(&self) {
        let (_, count) = self.place();
        self.ask_form(Form {
            title: "Tách trang PDF (PDF Split)".into(),
            text: self.text.fill("Nhập các dải trang, mỗi dải thành một tệp PDF riêng (tệp có {0} trang). Nhiều tệp sẽ được gom vào một tệp .zip.", &[&count.to_string()]),
            agree: "Tách và tải xuống",
            fields: vec![text_field("Ví dụ: 1-3, 4-6", "")],
            submit: Box::new(move |app, fields| {
                let ranges = app.ranges_in(&fields[0], count)?;
                Ok(Box::new(move |app| app.split_file(ranges)))
            }),
        });
    }

    pub(super) fn ask_rotation(&self) {
        let (current, count) = self.place();
        self.ask_form(Form {
            title: "Xoay trang PDF".into(),
            text: self.text.fill(RANGE_HINT, &[&count.to_string()]),
            agree: "Xoay trang",
            fields: vec![text_field("Trang", &(current + 1).to_string()), FormField { picked: 1, ..choice_field("Góc xoay", self.labels(&ANGLES)) }],
            submit: Box::new(move |app, fields| {
                let pages = unique_pages(&app.ranges_in(&fields[0], count)?);
                let (turned, angle) = (pages.len(), picked(&fields[1], &ANGLES));
                Ok(Box::new(move |app| {
                    app.change_file(move |file| rotate(file, angle, &pages), move |app| app.tell_with("Đã xoay {0} trang và lưu vào tệp", &[&turned.to_string()]));
                }))
            }),
        });
    }

    pub(super) fn ask_deletion(&self) {
        let (current, count) = self.place();
        self.ask_form(Form {
            title: "Xoá trang PDF".into(),
            text: self.text.fill(RANGE_HINT, &[&count.to_string()]),
            agree: "Xoá trang",
            fields: vec![text_field("Trang", &(current + 1).to_string())],
            submit: Box::new(move |app, fields| {
                let pages = unique_pages(&app.ranges_in(&fields[0], count)?);
                if pages.len() >= count {
                    return Err(problem(&app.text, &PdfError::NothingLeft));
                }
                Ok(Box::new(move |app| app.confirm_deletion(pages)))
            }),
        });
    }

    fn confirm_deletion(&self, pages: Vec<usize>) {
        let removed = pages.len();
        self.ask_form(Form {
            title: self.text.fill("Xoá {0} trang khỏi tệp PDF?", &[&removed.to_string()]),
            text: String::new(),
            agree: "Xoá trang",
            fields: Vec::new(),
            submit: Box::new(move |_, _| {
                let pages = pages.clone();
                let deed: Deed = Box::new(move |app| {
                    app.change_file(
                        move |file| delete(file, &pages),
                        move |app| app.tell_with("Đã xoá {0} trang. Tài liệu còn {1} trang.", &[&removed.to_string(), &app.place().1.to_string()]),
                    );
                });
                Ok(deed)
            }),
        });
    }

    pub(super) fn ask_crop(&self) {
        let (current, count) = self.place();
        let scope = vec![self.text.t("Mọi trang").into(), self.text.fill("Chỉ trang {0}", &[&(current + 1).to_string()]).into()];
        self.ask_form(Form {
            title: "Cắt xén lề trang (Crop Pages)".into(),
            text: "Nhập lề cần cắt bỏ (mm), tính theo hướng trang đang hiển thị. Phần bị cắt được ẩn khỏi trang khi xem và in.".into(),
            agree: "Áp dụng cắt lề",
            fields: vec![text_field("Lề trên (mm)", "0"), text_field("Lề dưới (mm)", "0"), text_field("Lề trái (mm)", "0"), text_field("Lề phải (mm)", "0"), choice_field("Phạm vi", scope)],
            submit: Box::new(move |app, fields| {
                let sizes: Option<Vec<f32>> = fields[..4].iter().map(millimetres).collect();
                let Some(sizes) = sizes else { return Err(app.text.t("Lề phải là số từ 0 trở lên (mm).")) };
                if sizes.iter().all(|size| *size == 0.0) {
                    return Err(problem(&app.text, &PdfError::NoMargin));
                }
                let margins = Margins { top: sizes[0] * MM_TO_PT, bottom: sizes[1] * MM_TO_PT, left: sizes[2] * MM_TO_PT, right: sizes[3] * MM_TO_PT };
                let pages: Vec<usize> = if fields[4].picked == 0 { (0..count).collect() } else { vec![current] };
                let cut = pages.len();
                Ok(Box::new(move |app| {
                    app.change_file(move |file| crop(file, margins, &pages), move |app| app.tell_with("Đã cắt lề {0} trang", &[&cut.to_string()]));
                }))
            }),
        });
    }

    pub(super) fn ask_numbers(&self) {
        let (_, count) = self.place();
        let total = count.to_string();
        self.ask_form(Form {
            title: "Đánh số trang".into(),
            text: self.text.fill("Số trang được in lên cả {0} trang của tệp PDF.", &[&total]),
            agree: "Đánh số trang",
            fields: vec![choice_field("Vị trí", self.labels(&PLACES)), choice_field("Kiểu số", vec![format!("1 / {total}").into(), "1".into()])],
            submit: Box::new(move |_, fields| {
                let place = picked(&fields[0], &PLACES);
                let format = if fields[1].picked == 0 { NumberFormat::OfTotal } else { NumberFormat::Number };
                Ok(Box::new(move |app| {
                    app.change_file(move |file| number_pages(file, place, format), move |app| app.tell_with("Đã đánh số {0} trang", &[&count.to_string()]));
                }))
            }),
        });
    }

    pub(super) fn ask_compression(&self) {
        let size = self.with_reader(|reader| reader.document.file().len()).unwrap_or_default();
        self.ask_form(Form {
            title: "Nén dung lượng PDF (Compressor)".into(),
            text: self.text.fill("Lưu lại cấu trúc tệp ở dạng gọn hơn (object stream). Ảnh bên trong không bị nén lại nên chất lượng giữ nguyên; mức giảm tuỳ từng tệp và có thể bằng 0. Kích thước hiện tại: {0}.", &[&size_label(size)]),
            agree: "Tiến hành nén",
            fields: Vec::new(),
            submit: Box::new(|_, _| Ok(Box::new(Self::compress_file))),
        });
    }

    pub(super) fn ask_properties(&self) {
        let size = self.with_reader(|reader| {
            let current = reader.view.current();
            (current, reader.document.pages().len(), reader.document.pages().get(current).copied().unwrap_or_default())
        });
        let Some((current, count, paper)) = size else { return };
        self.work_on_file(
            |file| Ok((file.len(), Properties::read(file)?)),
            move |app, (size, had)| {
                let whole = |points: f32| (points / MM_TO_PT).round().to_string();
                let facts = app.text.fill("Số trang: {0} · Dung lượng: {1} · Khổ trang {2}: {3} × {4} mm", &[&count.to_string(), &size_label(size), &(current + 1).to_string(), &whole(paper.0), &whole(paper.1)]);
                app.ask_form(Form {
                    title: "Thuộc tính tài liệu".into(),
                    text: facts,
                    agree: "Lưu",
                    fields: vec![text_field("Tiêu đề", &had.title), text_field("Tác giả", &had.author), text_field("Chủ đề", &had.subject), text_field("Từ khoá (cách nhau bằng dấu phẩy)", &had.keywords)],
                    submit: Box::new(|_, fields| {
                        let text = |at: usize| fields[at].value.trim().to_owned();
                        let wanted = Properties { title: text(0), author: text(1), subject: text(2), keywords: text(3) };
                        Ok(Box::new(move |app| app.change_file(move |file| wanted.write(file), |app| app.tell_with("Đã lưu thuộc tính vào tệp PDF", &[]))))
                    }),
                });
            },
        );
    }
}
