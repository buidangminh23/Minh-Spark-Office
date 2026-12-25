use super::cells::span;
use crate::app::App;
use crate::desk::{text_field, Form};
use office_sheet::{Axis, NameProblem};

const LARGEST_LINE: f64 = 2000.0;

fn name_problem(problem: NameProblem) -> &'static str {
    match problem {
        NameProblem::Empty => "Tên trang tính không được để trống.",
        NameProblem::TooLong => "Tên trang tính dài tối đa 31 ký tự.",
        NameProblem::Letters => "Tên trang tính không được chứa các ký tự : \\ / ? * [ ] hoặc dấu nháy đơn ở đầu, cuối.",
        NameProblem::Taken => "Đã có trang tính dùng tên này.",
    }
}

impl App {
    pub(super) fn ask_sheet_name(&self, id: &str) {
        let found = self.with_book(|book| {
            let wanted = if id.is_empty() { &*book.view.sheet } else { id };
            book.document.sheet(wanted).ok().map(|sheet| (sheet.id.clone(), sheet.name.to_string()))
        });
        let Some(Some((sheet, name))) = found else { return };
        self.ask_form(Form {
            title: "Tên trang tính".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("", &name)],
            submit: Box::new(move |app, fields| {
                let (sheet, name) = (sheet.clone(), fields[0].value.trim().to_owned());
                if let Some(problem) = app.with_book(|book| book.document.check_name(Some(&sheet), &name).err()).flatten() {
                    return Err(app.text.t(name_problem(problem)));
                }
                Ok(Box::new(move |app| {
                    app.edit(|document, _, _| document.rename_sheet(&sheet, &name));
                }))
            }),
        });
    }

    pub(super) fn ask_size(&self, axis: Axis) {
        let size = self.with_book(|book| book.view.line_size(axis, span(book.view.picked.area, axis).0)).unwrap_or_default();
        self.ask_form(Form {
            title: if axis == Axis::Rows { "Chiều cao dòng (px)" } else { "Độ rộng cột (px)" }.into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("", &size.round().to_string())],
            submit: Box::new(move |app, fields| {
                let size = fields[0].value.trim().parse::<f64>().ok().filter(|size| (1.0..=LARGEST_LINE).contains(size));
                let Some(size) = size else { return Err(app.text.t("Hãy nhập một số từ 1 đến 2000.")) };
                Ok(Box::new(move |app| app.resize_lines(axis, size)))
            }),
        });
    }

    fn resize_lines(&self, axis: Axis, size: f64) {
        self.edit(|document, sheet, picked| {
            let (first, last) = span(picked.area, axis);
            document.set_size(sheet, axis, first..=last, Some(size))
        });
    }
}
