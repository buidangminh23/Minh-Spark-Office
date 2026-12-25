use super::export::{office_file, File, BYTE_ORDER_MARK};
use super::render::{opened_deck, slide_picture, slide_pictures};
use super::web_show::{web_show, WebWords};
use crate::app::App;
use office_core::FileKind;

const HIDDEN: &str = "Mọi trang chiếu đang ẩn. Hiện ít nhất một trang để trình chiếu.";

fn outline_file(content: &[u8], stem: &str, untitled: &str) -> Result<File, String> {
    let words = opened_deck(content)?.outline_text(untitled);
    Ok((format!("{stem}.txt"), format!("{BYTE_ORDER_MARK}{words}").into_bytes()))
}

fn show_file(file: File, stem: &str) -> Result<File, String> {
    Ok((format!("{stem}.ppsx"), office_deck::as_show(&file.1).map_err(|error| error.to_string())?))
}

impl App {
    pub(super) fn export_deck_as(&self, form: &str) {
        match form {
            "ppsx" => self.export_show_file(),
            "txt" => {
                let untitled = self.text.t("(Không có tiêu đề)");
                self.make(move |_, content, stem| outline_file(content, stem, &untitled), Self::save_made);
            }
            "html" | "pngs" if self.is_all_hidden() => self.tell(HIDDEN),
            "html" => self.export_web_show(),
            "pngs" => self.make(|_, content, stem| slide_pictures(content, stem), Self::save_made),
            _ => self.export_slide_picture(),
        }
    }

    fn is_all_hidden(&self) -> bool {
        self.with_deck(|deck| (0..deck.document.slide_count()).all(|index| deck.document.is_slide_hidden(index))).unwrap_or_default()
    }

    fn export_show_file(&self) {
        let id = self.desk.current.borrow().clone();
        self.make(move |core, content, stem| show_file(office_file(core, FileKind::Slide, (&id, stem), content)?, stem), Self::save_made);
    }

    fn export_web_show(&self) {
        let words = WebWords { language: self.text.code(), back: self.text.t("Trước"), next: self.text.t("Sau") };
        self.make(move |_, content, stem| Ok((format!("{stem}-Offline.html"), web_show(content, stem, &words)?)), Self::save_made);
    }

    fn export_slide_picture(&self) {
        let index = self.with_deck(|deck| deck.view.slide()).unwrap_or_default();
        self.make(move |_, content, stem| Ok((format!("{stem} - {}.png", index + 1), slide_picture(content, index)?)), Self::save_made);
    }
}
