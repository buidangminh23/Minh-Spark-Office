use super::deck_paper::{deck_pdf, DeckPrint, Layout};
use super::render::{doc_pdf, doc_pictures, doc_plain, slide_picture};
use super::{choice_field, Form};
use crate::app::App;
use crate::{Act, FormField};
use office_core::{Core, FileKind};
use office_doc::Plain;
use slint::SharedString;
use std::sync::Arc;

const EXPORTED: &str = "Đã xuất tệp {0}";
const EXPORT_FAILED: &str = "Chưa xuất được tài liệu. Nội dung của bạn vẫn còn nguyên, hãy thử lại.";
const BYTE_ORDER_MARK: &str = "\u{feff}";
const LAYOUTS: [(&str, Layout); 7] = [
    ("Mỗi trang 1 trang chiếu", Layout::Full),
    ("Trang chiếu kèm ghi chú", Layout::Notes),
    ("Tờ phát tay · 2 trang chiếu", Layout::Handout(1, 2)),
    ("Tờ phát tay · 3 trang chiếu", Layout::Handout(1, 3)),
    ("Tờ phát tay · 4 trang chiếu", Layout::Handout(2, 2)),
    ("Tờ phát tay · 6 trang chiếu", Layout::Handout(2, 3)),
    ("Tờ phát tay · 9 trang chiếu", Layout::Handout(3, 3)),
];

type File = (String, Vec<u8>);

fn office_file(core: &Core, kind: FileKind, (id, stem): (&str, &str), content: &[u8]) -> Result<File, String> {
    let original = core.original(id).map_err(|error| error.code().to_owned())?.map(|original| original.bytes);
    if kind == FileKind::Slide {
        let file = office_deck::write(content, stem, original.as_deref()).map_err(|error| error.to_string())?;
        return Ok((format!("{stem}.pptx"), file));
    }
    let file = office_word::write(content, stem, original.as_deref()).map_err(|error| error.to_string())?;
    Ok((format!("{stem}.docx"), file))
}

fn plain_file(content: &[u8], stem: &str, ending: &str, plain: Plain) -> Result<File, String> {
    let mut file = if plain == Plain::Text { BYTE_ORDER_MARK.as_bytes().to_vec() } else { Vec::new() };
    file.extend(doc_plain(content, stem, plain)?);
    Ok((format!("{stem}.{ending}"), file))
}

fn layout_for(per_page: u32) -> i32 {
    let holds = |layout: &Layout| matches!(layout, Layout::Handout(columns, rows) if columns * rows == per_page as usize);
    LAYOUTS.iter().position(|(_, layout)| holds(layout)).unwrap_or_default() as i32
}

impl App {
    pub(crate) fn export_act(&self, act: Act, value: &str) -> bool {
        let is_deck = self.kind() == Some(FileKind::Slide);
        match act {
            Act::ImportFile => self.pick_files(false),
            Act::ExportOffice => self.export_office(),
            Act::ExportPdf | Act::Print if is_deck => self.ask_deck_print(act == Act::Print),
            Act::ExportPdf | Act::Print => self.make_pdf(act == Act::Print, doc_pdf),
            Act::ExportFile if is_deck => self.export_slide_picture(),
            Act::ExportFile => self.export_doc_as(value),
            _ => return false,
        }
        true
    }

    fn make<T: Send + 'static>(&self, work: impl FnOnce(&Core, &[u8], &str) -> Result<T, String> + Send + 'static, done: impl FnOnce(&Self, T) + Send + 'static) {
        self.commit_entry();
        let stem = self.stem();
        let content = match self.with_tab(|tab| tab.paper.bytes()) {
            Some(Ok(content)) => content,
            Some(Err(error)) => return self.export_broke(&error),
            None => return,
        };
        self.editor().set_busy(self.text.t("Đang dựng tệp…").into());
        self.in_background(
            move |core| work(core, &content, &stem),
            move |app, made| {
                app.editor().set_busy("".into());
                app.open_waiting();
                match made {
                    Ok(made) => done(app, made),
                    Err(error) => app.export_broke(&error),
                }
            },
        );
    }

    fn export_broke(&self, error: &str) {
        eprintln!("export: {error}");
        self.fail(EXPORT_FAILED);
    }

    fn save_made(&self, (name, file): File) {
        self.save_as(&name, file, EXPORTED);
    }

    fn export_office(&self) {
        let Some(kind) = self.kind() else { return };
        let id = self.desk.current.borrow().clone();
        self.make(move |core, content, stem| office_file(core, kind, (&id, stem), content), Self::save_made);
    }

    fn make_pdf(&self, prints: bool, build: impl FnOnce(&[u8], &str) -> Result<Vec<u8>, String> + Send + 'static) {
        self.make(
            move |_, content, stem| Ok((format!("{stem}.pdf"), build(content, stem)?)),
            move |app, (name, file)| if prints { app.print_file(Arc::new(file)) } else { app.save_as(&name, file, EXPORTED) },
        );
    }

    fn export_slide_picture(&self) {
        let index = self.with_deck(|deck| deck.view.slide()).unwrap_or_default();
        self.make(move |_, content, stem| Ok((format!("{stem} - {}.png", index + 1), slide_picture(content, index)?)), Self::save_made);
    }

    fn export_doc_as(&self, ending: &str) {
        let plain = match ending {
            "html" => Plain::Web,
            "md" => Plain::Markdown,
            "txt" => Plain::Text,
            _ => return self.make(|_, content, stem| doc_pictures(content, stem), Self::save_made),
        };
        if !plain.keeps_equations() && self.with_writing(|writing| writing.document.has_equations()) == Some(true) {
            return self.offer_web("Trang web (.html)");
        }
        let ending = ending.to_owned();
        self.make(move |_, content, stem| plain_file(content, stem, &ending, plain), Self::save_made);
    }

    fn ask_deck_print(&self, prints: bool) {
        self.commit_entry();
        let hidden = self.with_deck(|deck| (0..deck.document.slide_count()).filter(|index| deck.document.is_slide_hidden(*index)).count()).unwrap_or_default();
        let count = self.with_deck(|deck| deck.document.slide_count()).unwrap_or_default();
        let translated = |labels: &[&str]| labels.iter().map(|label| SharedString::from(self.text.t(label))).collect::<Vec<_>>();
        let usual = self.with_deck(|deck| deck.document.handout_master()).flatten().map_or(0, |master| layout_for(master.per_page));
        let mut fields = vec![FormField { picked: usual, ..choice_field("Bố cục in", translated(&LAYOUTS.map(|entry| entry.0))) }];
        if hidden > 0 {
            fields.push(FormField { picked: i32::from(hidden == count), ..choice_field("In cả trang chiếu ẩn", translated(&["Không", "Có"])) });
        }
        self.ask_form(Form {
            title: if prints { "In bài thuyết trình" } else { "Xuất PDF" }.into(),
            text: String::new(),
            agree: if prints { "In" } else { "Xuất PDF" },
            fields,
            submit: Box::new(move |app, fields| {
                let layout = usize::try_from(fields[0].picked).ok().and_then(|at| LAYOUTS.get(at)).map_or(Layout::Full, |entry| entry.1);
                let with_hidden = fields.get(1).is_some_and(|field| field.picked == 1);
                if hidden == count && !with_hidden {
                    return Err(app.text.t("Mọi trang chiếu đều đang ẩn. Hãy chọn in cả trang chiếu ẩn."));
                }
                let choice = DeckPrint { layout, with_hidden, notes_title: app.text.t("Ghi chú · Trang chiếu {0}"), no_notes: app.text.t("Không có ghi chú.") };
                Ok(Box::new(move |app| app.make_pdf(prints, move |content, stem| deck_pdf(content, stem, &choice))))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_pdf::page_texts;
    use serde_json::json;

    const NOTES: &str = "Nói chậm phần này";

    fn letter() -> Vec<u8> {
        let content = serde_json::to_vec(&json!({ "kind": "doc", "json": "<h1>Hợp đồng mẫu</h1><p>Bên A: Nguyễn Văn A</p>" })).unwrap();
        crate::desk::Paper::open(FileKind::Doc, &content).unwrap().unwrap().bytes().unwrap()
    }

    fn deck(slides: usize) -> Vec<u8> {
        let content = crate::desk::Paper::blank(FileKind::Slide, "Mẫu.pptx").unwrap().bytes().unwrap();
        let office_slide::Opened::Ready(mut document) = office_slide::Document::open(&content).unwrap() else { panic!("a blank deck opens") };
        for index in 1..slides {
            document.duplicate_slide(index - 1).unwrap();
        }
        document.set_notes(0, NOTES).unwrap();
        document.hide_slide(slides - 1, true).unwrap();
        document.bytes().unwrap()
    }

    fn choice(layout: Layout, with_hidden: bool) -> DeckPrint {
        DeckPrint { layout, with_hidden, notes_title: "Ghi chú · Trang chiếu {0}".into(), no_notes: "Không có ghi chú.".into() }
    }

    fn pages(file: Vec<u8>) -> usize {
        crate::pdf::Reader::from_file(file).unwrap().view.pages()
    }

    #[test]
    fn a_letter_becomes_a_pdf_with_readable_words() {
        let file = Arc::new(doc_pdf(&letter(), "Hợp đồng").unwrap());
        let words = page_texts(file, &[0]).unwrap().concat();
        assert!(words.contains("Hợp đồng mẫu") && words.contains("Bên A: Nguyễn Văn A"), "{words}");
    }

    #[test]
    fn every_print_layout_puts_the_right_slides_on_paper() {
        let content = deck(5);
        for (layout, with_hidden, expected) in [(Layout::Full, false, 4), (Layout::Full, true, 5), (Layout::Notes, true, 5), (Layout::Handout(1, 2), true, 3), (Layout::Handout(3, 3), true, 1)] {
            assert_eq!(pages(deck_pdf(&content, "Mẫu", &choice(layout, with_hidden)).unwrap()), expected, "{layout:?}");
        }
        let notes = Arc::new(deck_pdf(&content, "Mẫu", &choice(Layout::Notes, true)).unwrap());
        assert!(page_texts(notes, &[0]).unwrap().concat().contains(NOTES));
    }

    #[test]
    fn pages_and_slides_become_pictures() {
        let (name, file) = doc_pictures(&letter(), "Hợp đồng").unwrap();
        assert_eq!((name.as_str(), &file[1..4]), ("Hợp đồng.png", &b"PNG"[..]));
        assert_eq!(&slide_picture(&deck(2), 1).unwrap()[1..4], b"PNG");
    }

    #[test]
    fn an_office_file_reads_back() {
        let bench = crate::sheet::tests::bench();
        let (name, file) = office_file(&bench.core, FileKind::Doc, ("none", "Hợp đồng"), &letter()).unwrap();
        assert_eq!(name, "Hợp đồng.docx");
        let read = String::from_utf8(office_word::read(&file).unwrap().content).unwrap();
        assert!(read.contains("Nguyễn Văn A"), "{read}");
        let (name, file) = office_file(&bench.core, FileKind::Slide, ("none", "Mẫu"), &deck(2)).unwrap();
        assert_eq!(name, "Mẫu.pptx");
        assert!(office_deck::read(&file, &name).is_ok());
    }
}
