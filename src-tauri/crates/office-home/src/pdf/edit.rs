use super::words::{problem, size_label};
use crate::app::App;
use crate::Act;
use office_pdf::{compress, insert_blank, insert_image, looks_like_pdf, merge, PdfError};

const WORKING: &str = "Đang xử lý tệp PDF…";
const IMAGE_ENDINGS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

impl App {
    pub(super) fn pages_act(&self, act: Act) -> bool {
        match act {
            Act::BlankPage => self.add_blank_page(),
            Act::ImagePage => self.add_image_page(),
            Act::MergeFiles => self.merge_files(),
            Act::NumberPages => self.ask_numbers(),
            Act::RotatePages => self.ask_rotation(),
            Act::DeletePages => self.ask_deletion(),
            Act::ExtractPages | Act::Split => self.ask_split(),
            Act::Crop => self.ask_crop(),
            Act::Compress => self.ask_compression(),
            Act::Properties => self.ask_properties(),
            _ => return false,
        }
        true
    }

    pub(super) fn place(&self) -> (usize, usize) {
        self.with_reader(|reader| (reader.view.current(), reader.view.pages())).unwrap_or((0, 1))
    }

    pub(super) fn work_on_file<T: Send + 'static>(&self, work: impl FnOnce(&[u8]) -> Result<T, PdfError> + Send + 'static, done: impl FnOnce(&Self, T) + Send + 'static) {
        let Some(file) = self.with_reader(|reader| reader.document.file()) else { return };
        let id = self.desk.current.borrow().clone();
        self.editor().set_busy(self.text.t(WORKING).into());
        self.in_background(
            move |_| work(&file),
            move |app, outcome| {
                app.editor().set_busy("".into());
                app.open_waiting();
                if *app.desk.current.borrow() != id {
                    return;
                }
                match outcome {
                    Ok(made) => done(app, made),
                    Err(error) => app.fail(&problem(&app.text, &error)),
                }
            },
        );
    }

    pub(super) fn change_file(&self, work: impl FnOnce(&[u8]) -> Result<Vec<u8>, PdfError> + Send + 'static, done: impl FnOnce(&Self) + Send + 'static) {
        self.work_on_file(work, move |app, file| {
            if app.put_file(file) {
                done(app);
            }
        });
    }

    fn put_file(&self, file: Vec<u8>) -> bool {
        let outcome = self.with_reader(|reader| {
            reader.document.replace(file)?;
            reader.follow_document();
            Ok::<_, PdfError>(())
        });
        match outcome {
            Some(Ok(())) => {
                self.touched();
                true
            }
            Some(Err(error)) => {
                self.fail(&problem(&self.text, &error));
                false
            }
            None => false,
        }
    }

    pub(super) fn tell_with(&self, pattern: &str, values: &[&str]) {
        self.tell(&self.text.fill(pattern, values));
    }

    fn add_blank_page(&self) {
        let after = self.place().0;
        self.change_file(
            move |file| insert_blank(file, after),
            move |app| {
                app.go_to_page(after + 1);
                app.tell_with("Đã chèn trang trống thành trang {0}. Tài liệu có {1} trang.", &[&(after + 2).to_string(), &app.place().1.to_string()]);
            },
        );
    }

    fn add_image_page(&self) {
        self.pick_then("PNG, JPG, WebP", &IMAGE_ENDINGS, false, |app, files| {
            let Some((_, image)) = files.into_iter().next() else { return };
            let after = app.place().0;
            app.change_file(
                move |file| insert_image(file, &image, after),
                move |app| {
                    app.go_to_page(after + 1);
                    app.tell_with("Đã chèn ảnh thành trang {0}. Tài liệu có {1} trang.", &[&(after + 2).to_string(), &app.place().1.to_string()]);
                },
            );
        });
    }

    fn merge_files(&self) {
        self.pick_then("PDF", &["pdf"], true, Self::merge_picked);
    }

    pub(super) fn merge_picked(&self, files: Vec<(String, Vec<u8>)>) {
        if let Some((name, _)) = files.iter().find(|(_, file)| !looks_like_pdf(file)) {
            return self.fail(&self.text.fill("\"{0}\" không phải tệp PDF hợp lệ. Chưa ghép tệp nào.", &[name]));
        }
        let count = files.len();
        let (names, files): (Vec<String>, Vec<Vec<u8>>) = files.into_iter().unzip();
        let work = move |file: &[u8]| match merge(file, &files) {
            Err(PdfError::MergedFile { file, locked }) => Ok(Err((names.get(file).cloned().unwrap_or_default(), locked))),
            Err(PdfError::NotPortable { file, .. }) => Ok(Err((names.get(file).cloned().unwrap_or_default(), false))),
            other => other.map(Ok),
        };
        self.work_on_file(work, move |app, outcome| match outcome {
            Ok(file) => {
                if app.put_file(file) {
                    app.tell_with("Đã ghép {0} tệp. Tài liệu hiện có {1} trang.", &[&count.to_string(), &app.place().1.to_string()]);
                }
            }
            Err((name, true)) => app.fail(&app.text.fill("\"{0}\" đang được đặt mật khẩu. Chưa ghép tệp nào.", &[&name])),
            Err((name, false)) => app.fail(&app.text.fill("Không ghép được \"{0}\". Chưa ghép tệp nào.", &[&name])),
        });
    }

    pub(super) fn compress_file(&self) {
        let work = |file: &[u8]| Ok((file.len(), compress(file)?));
        self.work_on_file(work, |app, (before, smaller)| match smaller {
            None => app.tell_with("Tệp đã gọn sẵn ({0}), không giảm thêm được. Tài liệu giữ nguyên.", &[&size_label(before)]),
            Some(file) => {
                let after = file.len();
                if app.put_file(file) {
                    let percent = ((before - after) * 100).div_ceil(before.max(1));
                    app.tell_with("Đã nén: {0} → {1} (giảm {2}%)", &[&size_label(before), &size_label(after), &percent.to_string()]);
                }
            }
        });
    }

    pub(super) fn load_file(&self, name: String, file: Vec<u8>) {
        if !looks_like_pdf(&file) {
            return self.fail(&self.text.fill("\"{0}\" không phải tệp PDF hợp lệ", &[&name]));
        }
        self.change_file(
            move |_| Ok(file),
            move |app| {
                app.rename_document(&name);
                app.go_to_page(0);
                app.tell_with("Đã nạp tệp PDF: {0}", &[&name]);
            },
        );
    }
}
