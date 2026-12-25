use crate::app::App;
use crate::Act;
use office_pdf::{extract, page_texts, PageRange, PdfError};
use std::io::{Cursor, Write};
use std::sync::Arc;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const BYTE_ORDER_MARK: &str = "\u{feff}";
const DOWNLOADED: &str = "Đã tải xuống tệp PDF";

fn zipped(files: &[(String, Vec<u8>)]) -> Result<Vec<u8>, PdfError> {
    let failed = |error: String| PdfError::Failed(error);
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, file) in files {
        archive.start_file(name.as_str(), options).map_err(|error| failed(error.to_string()))?;
        archive.write_all(file).map_err(|error| failed(error.to_string()))?;
    }
    Ok(archive.finish().map_err(|error| failed(error.to_string()))?.into_inner())
}

pub(super) fn parts_of(file: &[u8], ranges: &[PageRange], stem: &str) -> Result<(String, Vec<u8>), PdfError> {
    let mut parts = ranges.iter().map(|range| Ok((format!("{stem}_trang_{}.pdf", range.label), extract(file, &range.pages)?))).collect::<Result<Vec<_>, PdfError>>()?;
    if parts.len() == 1 { Ok(parts.remove(0)) } else { Ok((format!("{stem}_tach_trang.zip"), zipped(&parts)?)) }
}

impl App {
    pub(super) fn pdf_file_act(&self, act: Act) -> bool {
        match act {
            Act::ExportFile => {
                if let Some(file) = self.with_reader(|reader| reader.document.file()) {
                    self.save_as(&format!("{}.pdf", self.stem()), file.to_vec(), DOWNLOADED);
                }
            }
            Act::Print => {
                if let Some(file) = self.with_reader(|reader| reader.document.file()) {
                    self.print_file(file);
                }
            }
            Act::ImportFile => self.pick_then("PDF", &["pdf"], false, |app, files| {
                if let Some((name, file)) = files.into_iter().next() {
                    app.load_file(name, file);
                }
            }),
            Act::ExportText => self.export_text(),
            Act::CopyText => self.copy_page_text(),
            _ => return false,
        }
        true
    }

    pub(super) fn split_file(&self, ranges: Vec<PageRange>) {
        let (stem, count) = (self.stem(), ranges.len());
        self.work_on_file(
            move |file| parts_of(file, &ranges, &stem),
            move |app, (name, bytes)| app.save_as(&name, bytes, if count == 1 { "Đã tách và tải xuống 1 tệp PDF" } else { "Đã tách các tệp PDF và tải xuống dạng .zip" }),
        );
    }

    fn export_text(&self) {
        let (_, count) = self.place();
        let heading = self.text.t("Trang {0}");
        let work = move |file: &[u8]| {
            let texts = page_texts(Arc::new(file.to_vec()), &(0..count).collect::<Vec<_>>())?;
            if texts.iter().all(|text| text.trim().is_empty()) {
                return Ok(None);
            }
            let page = |(at, text): (usize, &String)| format!("--- {} ---\n{}", heading.replace("{0}", &(at + 1).to_string()), text.trim_end());
            Ok(Some(texts.iter().enumerate().map(page).collect::<Vec<_>>().join("\n\n")))
        };
        self.work_on_file(work, |app, text| match text {
            Some(text) => app.save_as(&format!("{}.txt", app.stem()), format!("{BYTE_ORDER_MARK}{text}").into_bytes(), "Đã xuất tệp {0}"),
            None => app.fail("Tệp PDF này không có lớp chữ (có thể là bản quét). Dùng OCR PDF để nhận dạng chữ."),
        });
    }

    fn copy_page_text(&self) {
        let (page, _) = self.place();
        let work = move |file: &[u8]| Ok(page_texts(Arc::new(file.to_vec()), &[page])?.concat());
        self.work_on_file(work, move |app, text| {
            let number = (page + 1).to_string();
            if text.trim().is_empty() {
                app.fail(&app.text.fill("Trang {0} không có lớp chữ để sao chép (có thể là bản quét). Dùng OCR PDF để nhận dạng chữ.", &[&number]));
            } else if app.desk.board.borrow_mut().put(&text, app.threaded) {
                app.tell_with("Đã sao chép chữ của trang {0}", &[&number]);
            } else {
                app.fail("Chưa chép được vào bộ nhớ tạm của máy. Hãy thử lại.");
            }
        });
    }
}
