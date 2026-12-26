use super::Paper;
use crate::app::App;
use crate::pdf::Reader;
use crate::{drafts, Dialog};
use office_core::{now_ms, Core, FileKind, FileMeta, Scope};
use std::path::{Path, PathBuf};

const PREVIEW_LETTERS: usize = 160;
const MOST_NOTICES: usize = 2;
const LARGEST_TEXT: usize = 4 * 1024 * 1024;
const BYTE_ORDER_MARK: char = '\u{feff}';

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Pdf,
    Word,
    Excel,
    PowerPoint,
    Text,
}

struct Read {
    bytes: Vec<u8>,
    paper: Paper,
    notices: Vec<String>,
}

struct Taken {
    meta: FileMeta,
    paper: Paper,
    notices: Vec<String>,
}

impl Format {
    fn of(path: &Path) -> Option<Self> {
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "pdf" => Some(Self::Pdf),
            "docx" => Some(Self::Word),
            "xlsx" => Some(Self::Excel),
            "pptx" => Some(Self::PowerPoint),
            "txt" => Some(Self::Text),
            _ => None,
        }
    }

    fn keeps_original(self) -> bool {
        matches!(self, Self::Word | Self::Excel | Self::PowerPoint)
    }

    fn read(self, name: &str, file: Vec<u8>) -> Result<Read, String> {
        match self {
            Self::Pdf => {
                let paper = Paper::Pdf(Box::new(Reader::from_file(file)?));
                Ok(Read { bytes: paper.bytes()?, paper, notices: Vec::new() })
            }
            Self::Word => {
                let made = office_word::read(&file).map_err(|error| error.to_string())?;
                opened(FileKind::Doc, made.content, made.notices.iter().map(ToString::to_string).collect())
            }
            Self::Excel => opened(FileKind::Sheet, office_excel::read(&file, name).map_err(|error| error.to_string())?, Vec::new()),
            Self::PowerPoint => {
                let made = office_deck::read(&file, name).map_err(|error| error.to_string())?;
                opened(FileKind::Slide, made.content, made.notices.into_iter().map(|notice| notice.message).collect())
            }
            Self::Text => opened(FileKind::Doc, text_content(&file)?, Vec::new()),
        }
    }
}

fn opened(kind: FileKind, bytes: Vec<u8>, notices: Vec<String>) -> Result<Read, String> {
    let paper = Paper::open(kind, &bytes)?.ok_or("the file uses parts that only the full editor shows")?;
    Ok(Read { bytes, paper, notices })
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub(crate) fn text_content(file: &[u8]) -> Result<Vec<u8>, String> {
    if file.len() > LARGEST_TEXT {
        return Err("the text is too long".to_owned());
    }
    let text = std::str::from_utf8(file).map_err(|error| error.to_string())?.trim_start_matches(BYTE_ORDER_MARK).replace("\r\n", "\n");
    let blocks = text.split("\n\n").map(|block| block.trim_matches('\n')).filter(|block| !block.is_empty());
    let html: String = blocks.map(|block| format!("<p>{}</p>", escaped(block).replace('\n', "<br>"))).collect();
    let html = if html.is_empty() { "<p></p>".to_owned() } else { html };
    serde_json::to_vec(&serde_json::json!({ "kind": "doc", "json": html })).map_err(|error| error.to_string())
}

pub(super) fn first_meta(name: String, kind: FileKind, preview: &str, size: usize) -> FileMeta {
    let now = now_ms();
    let meta = FileMeta { id: String::new(), name, kind, created_at: now, updated_at: now, opened_at: now, starred: false, deleted_at: None, size: size as f64, preview: preview.to_owned() };
    FileMeta { id: drafts::new_file_id(&meta), ..meta }
}

impl App {
    pub(crate) fn store_new_docs(&self, files: Vec<(String, String, Vec<u8>)>, then: impl FnOnce(&Self) + Send + 'static) {
        let scope = self.scope.borrow().clone();
        self.in_background(
            move |core| {
                files.into_iter().try_for_each(|(name, preview, bytes)| {
                    let preview: String = preview.chars().take(PREVIEW_LETTERS).collect();
                    core.save_file(&scope, first_meta(name, FileKind::Doc, &preview, bytes.len()), Some(&bytes)).map(drop)
                })
            },
            move |app, stored| match stored {
                Ok(()) => then(app),
                Err(_) => app.fail(crate::messages::ACTION_FAILED),
            },
        );
    }
}

fn take(core: &Core, scope: &Scope, path: &Path) -> Result<Taken, String> {
    let format = Format::of(path).ok_or("the full editor opens this kind of file")?;
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let file = std::fs::read(path).map_err(|error| error.to_string())?;
    let original = format.keeps_original().then(|| file.clone());
    let Read { bytes, paper, notices } = format.read(&name, file)?;
    let facts = paper.facts();
    let meta = first_meta(name, facts.kind, facts.preview, bytes.len());
    let kept = original.map_or(Ok(()), |original| core.save_original(&meta.id, &meta.name, &original));
    kept.and_then(|()| core.save_file(scope, meta.clone(), Some(&bytes))).map_err(|error| error.code().to_owned())?;
    Ok(Taken { meta, paper, notices })
}

pub fn opens_here(paths: &[PathBuf]) -> bool {
    paths.iter().any(|path| Format::of(path).is_some())
}

impl App {
    pub(crate) fn import_files(&self, paths: Vec<PathBuf>) {
        self.shell().set_dialog(Dialog::Opening);
        let scope = self.scope.borrow().clone();
        let target = scope.clone();
        self.in_background(
            move |core| paths.into_iter().map(|path| take(core, &target, &path).map_err(|error| (path, error))).collect::<Vec<_>>(),
            move |app, files| {
                app.shell().set_dialog(Dialog::None);
                let mut refused = Vec::new();
                for file in files {
                    match file {
                        Ok(taken) => app.show_taken(taken, scope.clone()),
                        Err((path, error)) => {
                            eprintln!("desk: {error}");
                            refused.push(path);
                        }
                    }
                }
                app.request(refused.iter().filter_map(|path| Some(format!("import:{}", path.to_str()?))).collect());
                app.open_waiting();
            },
        );
    }

    fn show_taken(&self, taken: Taken, scope: Scope) {
        let kind = taken.meta.kind;
        self.show_document(taken.meta, scope, taken.paper);
        if kind != FileKind::Pdf {
            for notice in taken.notices.iter().take(MOST_NOTICES) {
                self.tell(&self.text.t(notice));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::sheet::tests::{bench, Bench};
    use crate::{Act, Ask, GridCursor, PointerStep, Popup};
    use office_core::{FileKind, Scope};
    use serde_json::json;
    use std::path::PathBuf;

    const LETTER: &str = "<h1>Hợp đồng mẫu</h1><p>Bên A: Nguyễn Văn A</p>";

    fn on_disk(bench: &Bench, name: &str, bytes: &[u8]) -> PathBuf {
        let path = bench.folder.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn word_file() -> Vec<u8> {
        let content = serde_json::to_vec(&json!({ "kind": "doc", "json": LETTER })).unwrap();
        office_word::write(&content, "Hợp đồng mẫu", None).unwrap()
    }

    fn deck_file() -> Vec<u8> {
        let content = crate::desk::Paper::blank(FileKind::Slide, "Mẫu.pptx").unwrap().bytes().unwrap();
        office_deck::write(&content, "Mẫu", None).unwrap()
    }

    fn workbook_file(sheet: &str) -> Vec<u8> {
        const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        const LINKS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        let relation = |id: &str, kind: &str, target: &str| format!(r#"<Relationship Id="{id}" Type="{LINKS}/{kind}" Target="{target}"/>"#);
        let relations = |list: String| format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{list}</Relationships>"#);
        let parts = [
            ("_rels/.rels", relations(relation("rId1", "officeDocument", "xl/workbook.xml"))),
            ("xl/_rels/workbook.xml.rels", relations(relation("rId1", "worksheet", "worksheets/sheet1.xml") + &relation("rId2", "styles", "styles.xml"))),
            ("xl/workbook.xml", format!(r#"<workbook xmlns="{MAIN}" xmlns:r="{LINKS}"><sheets><sheet name="Lương" sheetId="1" r:id="rId1"/></sheets></workbook>"#)),
            ("xl/styles.xml", format!(r##"<styleSheet xmlns="{MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.0\ &quot;m&quot;;\(#,##0.0\)"/></numFmts><fonts count="1"><font><b/><sz val="13"/><name val="Times New Roman"/></font></fonts><cellStyleXfs count="1"><xf fontId="0"/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="0" numFmtId="164"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"##)),
            ("xl/worksheets/sheet1.xml", format!(r#"<worksheet xmlns="{MAIN}">{sheet}</worksheet>"#)),
        ];
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (path, text) in parts {
            writer.start_file(path, zip::write::SimpleFileOptions::default()).unwrap();
            std::io::Write::write_all(&mut writer, text.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    const WAGES: &str = r#"<sheetData><row r="1"><c r="A1"><v>1200</v></c><c r="B1" s="1"><f>A1*2</f><v>2400</v></c><c r="C1" s="1"><f>-A1</f><v>-1200</v></c></row></sheetData>"#;

    #[test]
    fn an_excel_workbook_opens_here_with_its_font_formats_and_formulas() {
        let bench = bench();
        bench.app.open_paths(vec![on_disk(&bench, "Lương.xlsx", &workbook_file(WAGES))]);
        assert!(bench.launched.borrow().is_empty());
        bench.app.with_tab(|tab| {
            let crate::desk::Paper::Sheet(book) = &tab.paper else { panic!("the workbook is not a sheet") };
            let id = book.document.sheets().next().unwrap().id.clone();
            assert_eq!(book.document.shown_at(&id, 0, 1).text, "2.400,0 m");
            assert_eq!(book.document.shown_at(&id, 0, 2).text, "(1.200,0)");
            let style = book.document.shown_style(&id, 40, 5);
            assert_eq!((&style["ff"], &style["fs"], &style["bl"]), (&json!("Times New Roman"), &json!(13), &json!(1)));
        });
    }

    #[test]
    fn a_column_format_of_a_workbook_reaches_its_empty_cells() {
        let bench = bench();
        let columns = "<cols><col min=\"1\" max=\"1\" width=\"9\" style=\"1\"/></cols>";
        bench.app.open_paths(vec![on_disk(&bench, "Cột.xlsx", &workbook_file(&format!("{columns}{WAGES}")))]);
        assert!(bench.launched.borrow().is_empty());
        bench.app.with_tab(|tab| {
            let crate::desk::Paper::Sheet(book) = &tab.paper else { panic!("the workbook is not a sheet") };
            let id = book.document.sheets().next().unwrap().id.clone();
            assert_eq!(book.document.shown_at(&id, 0, 0).text, "1200");
            assert!(book.document.pattern_at(&id, 7, 0).is_some_and(|pattern| pattern.starts_with("#,##0.0")));
            assert_eq!(book.document.pattern_at(&id, 7, 1), None);
        });
    }

    #[test]
    fn a_workbook_with_filters_goes_to_the_web_editor() {
        let bench = bench();
        let filtered = on_disk(&bench, "Lọc.xlsx", &workbook_file(&format!("{WAGES}<autoFilter ref=\"A1:B2\"><filterColumn colId=\"0\"><filters><filter val=\"x\"/></filters></filterColumn></autoFilter>")));
        bench.app.open_paths(vec![filtered.clone()]);
        let launched = bench.launched.borrow();
        let sent: Vec<&String> = launched.iter().filter(|request| request.starts_with("import:")).collect();
        assert_eq!(sent, [&format!("import:{}", filtered.display())]);
    }

    #[test]
    fn links_and_filter_buttons_of_a_workbook_work_here() {
        const LINKED: &str = r#"<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Xem</t></is></c></row></sheetData><autoFilter ref="A1:B5"/><hyperlinks><hyperlink ref="A1" location="C4:D5"/></hyperlinks>"#;
        let bench = bench();
        bench.app.open_paths(vec![on_disk(&bench, "Liên kết.xlsx", &workbook_file(LINKED))]);
        assert!(bench.launched.borrow().is_empty());
        let sheets = bench.app.sheets();
        sheets.invoke_resized(1000.0, 500.0);
        let labels = || bench.app.sheet_menu(Popup::OnCell).rows.iter().map(|row| row.label.to_string()).collect::<Vec<_>>();
        assert!(labels().contains(&"Mở liên kết".to_owned()));
        sheets.invoke_hover(60.0, 32.0, true);
        assert_eq!(sheets.get_cursor(), GridCursor::Hand);
        sheets.invoke_pointer(PointerStep::Press, 60.0, 32.0, false, true, 0);
        assert_eq!(sheets.get_range(), "C4:D5");
        assert!(!labels().contains(&"Mở liên kết".to_owned()));
        bench.go("A1");
        bench.act(Act::Unlink, "");
        assert!(!labels().contains(&"Mở liên kết".to_owned()));
        let spot = (0..200).map(|step| 60.0 + step as f32).find(|&x| {
            sheets.invoke_hover(x, 36.0, false);
            sheets.get_cursor() == GridCursor::Hand
        });
        sheets.invoke_pointer(PointerStep::Press, spot.expect("the filter button is shown") + 3.0, 36.0, false, false, 0);
        assert_eq!(bench.app.editor().get_ask(), Ask::Web);
    }

    fn opened_kind(bench: &Bench) -> FileKind {
        bench.app.with_tab(|tab| tab.paper.facts().kind).unwrap()
    }

    #[test]
    fn office_files_from_the_disk_open_here_and_keep_their_original() {
        let bench = bench();
        for (name, file, kind) in [("Hợp đồng.docx", word_file(), FileKind::Doc), ("Báo cáo.PPTX", deck_file(), FileKind::Slide), ("Lương.xlsx", workbook_file(WAGES), FileKind::Sheet)] {
            bench.app.open_paths(vec![on_disk(&bench, name, &file)]);
            assert_eq!(bench.app.editor().get_title(), name);
            assert!(opened_kind(&bench) == kind, "{name}");
            let id = bench.app.desk.current.borrow().clone();
            assert!(bench.core.load_content(&Scope::Drafts, &id).unwrap().is_some());
            assert_eq!(bench.core.original(&id).unwrap().unwrap().bytes, file);
        }
        assert!(bench.launched.borrow().is_empty());
    }

    #[test]
    fn a_text_file_becomes_paragraphs() {
        let made = super::text_content("\u{feff}Dòng <1>\r\nDòng 2\r\n\r\nĐoạn sau".as_bytes()).unwrap();
        let made: serde_json::Value = serde_json::from_slice(&made).unwrap();
        assert_eq!(made["json"], "<p>Dòng &lt;1&gt;<br>Dòng 2</p><p>Đoạn sau</p>");
    }

    #[test]
    fn only_the_files_this_window_cannot_read_go_to_the_web_editor() {
        let bench = bench();
        let text = on_disk(&bench, "Ghi chú.txt", "Xin chào".as_bytes());
        let table = on_disk(&bench, "Bảng.xlsx", b"PK");
        let broken = on_disk(&bench, "Hỏng.docx", b"not a document");
        bench.app.open_paths(vec![text, table.clone(), broken.clone()]);
        assert_eq!(bench.app.editor().get_title(), "Ghi chú.txt");
        let launched = bench.launched.borrow();
        let sent: Vec<&String> = launched.iter().filter(|request| request.starts_with("import:")).collect();
        assert_eq!(sent, [&format!("import:{}", table.display()), &format!("import:{}", broken.display())]);
    }
}
