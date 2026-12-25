use super::export::{office_file, File, BYTE_ORDER_MARK};
use super::packages::{flat_xml, packed, template};
use super::render::{doc_made, doc_pages, doc_pdf, doc_plain, doc_xps, PageKind};
use crate::app::App;
use office_core::{Core, FileKind};
use office_doc::{FileFormat, Made, Plain};

pub(super) const NO_TABLES: &str = "Tài liệu chưa có bảng nào để xuất.";
const NOTHING_MADE: &str = "Không tạo được định dạng nào.";
const PARTLY_MADE: &str = "Đã tạo {0} tệp. Không tạo được: {1}";
const ALL: &str = "all";
const UNSAFE_IN_NAMES: [char; 9] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
const BUNDLE: [(&str, &str); 17] = [
    ("docx", "Word (.docx)"),
    ("dotx", "Mẫu Word (.dotx)"),
    ("doc", "Word 97-2003 (.doc)"),
    ("xml", "Word XML (.xml)"),
    ("odt", "OpenDocument (.odt)"),
    ("rtf", "Rich Text (.rtf)"),
    ("pdf", "PDF (.pdf)"),
    ("xps", "XPS (.xps)"),
    ("html", "Trang web (.html)"),
    ("mht", "Trang web một tệp (.mht)"),
    ("web-zip", "Trang web kèm ảnh (.zip)"),
    ("md", "Markdown (.md)"),
    ("txt", "Văn bản thuần (.txt)"),
    ("tex", "LaTeX (.tex)"),
    ("epub", "Sách điện tử (.epub)"),
    ("pptx", "PowerPoint (.pptx)"),
    ("png", "Ảnh PNG (.png)"),
];

#[derive(Clone, Copy)]
struct Source<'a> {
    core: &'a Core,
    id: &'a str,
    stem: &'a str,
    content: &'a [u8],
}

fn safe(name: &str) -> String {
    name.replace(UNSAFE_IN_NAMES, "_")
}

fn sealed(name: String, files: Vec<File>) -> Result<File, String> {
    let files: Vec<File> = files.into_iter().map(|(name, file)| (safe(&name), file)).collect();
    Ok((name, packed(&files)?))
}

impl Source<'_> {
    fn word(self) -> Result<Vec<u8>, String> {
        Ok(office_file(self.core, FileKind::Doc, (self.id, self.stem), self.content)?.1)
    }

    fn named(self, ending: &str, file: Vec<u8>) -> Result<File, String> {
        Ok((format!("{}.{ending}", self.stem), file))
    }

    fn pictures(self, kind: PageKind) -> Result<File, String> {
        let (stem, ending) = (self.stem, kind.ending());
        let mut pages = doc_pages(self.content, stem, kind)?;
        if pages.len() == 1 {
            return self.named(ending, pages.remove(0));
        }
        let width = pages.len().to_string().len();
        let files = pages.into_iter().zip(1..).map(|(page, number)| (format!("{stem} - trang {number:0width$}.{ending}"), page)).collect();
        sealed(format!("{stem} - anh {ending}.zip"), files)
    }

    fn written(self, ending: &str, format: FileFormat) -> Result<File, String> {
        let stem = self.stem;
        match doc_made(self.content, stem, format)? {
            Made::File(file) if format == FileFormat::Slideshow => Ok((format!("{stem} - trinh chieu.html"), file)),
            Made::File(file) if format == FileFormat::Deck => self.named(ending, office_deck::write(&file, stem, None).map_err(|error| error.to_string())?),
            Made::File(file) => self.named(ending, file),
            Made::Package(files) if files.is_empty() => Err(NO_TABLES.to_owned()),
            Made::Package(files) => {
                let name = match format {
                    FileFormat::WebFolder => format!("{stem} - web.zip"),
                    FileFormat::Latex => format!("{stem} - latex.zip"),
                    _ => format!("{stem}.{ending}"),
                };
                Ok((name, packed(&files)?))
            }
            Made::Tables(mut tables) => match tables.len() {
                0 => Err(NO_TABLES.to_owned()),
                1 => self.named(ending, tables.remove(0)),
                _ => sealed(format!("{stem} - bang csv.zip"), tables.into_iter().zip(1..).map(|(table, number)| (format!("{stem} - bang {number}.csv"), table)).collect()),
            },
        }
    }

    fn plain(self, ending: &str, plain: Plain) -> Result<File, String> {
        let mut file = if plain == Plain::Text { BYTE_ORDER_MARK.as_bytes().to_vec() } else { Vec::new() };
        file.extend(doc_plain(self.content, self.stem, plain)?);
        self.named(ending, file)
    }

    fn make(self, ending: &str) -> Result<File, String> {
        let format = match ending {
            "docx" => return self.named(ending, self.word()?),
            "dotx" => return self.named(ending, template(&self.word()?)?),
            "xml" => return self.named(ending, flat_xml(&self.word()?)?),
            "pdf" => return self.named(ending, doc_pdf(self.content, self.stem)?),
            "xps" => return self.named(ending, packed(&doc_xps(self.content, self.stem)?)?),
            "md" => return self.plain(ending, Plain::Markdown),
            "txt" => return self.plain(ending, Plain::Text),
            "png" => return self.pictures(PageKind::Png),
            "jpg" => return self.pictures(PageKind::Jpeg),
            "webp" => return self.pictures(PageKind::Webp),
            "doc" => FileFormat::OldWord,
            "odt" => FileFormat::OpenDocument,
            "rtf" => FileFormat::RichText,
            "html" => FileFormat::Web,
            "mht" => FileFormat::SingleWeb,
            "web-zip" => FileFormat::WebFolder,
            "tex" => FileFormat::Latex,
            "epub" => FileFormat::Book,
            "pptx" => FileFormat::Deck,
            "slides-html" => FileFormat::Slideshow,
            "xlsx" => FileFormat::Workbook,
            "csv" => FileFormat::Tables,
            _ => return Err(format!("unknown format {ending}")),
        };
        self.written(ending, format)
    }

    fn bundle(self) -> Result<(File, Vec<&'static str>), String> {
        let (mut files, mut failed) = (Vec::new(), Vec::new());
        for (ending, label) in BUNDLE {
            match self.make(ending) {
                Ok(file) => files.push(file),
                Err(error) => {
                    eprintln!("export {ending}: {error}");
                    failed.push(label);
                }
            }
        }
        if files.is_empty() {
            return Err(NOTHING_MADE.to_owned());
        }
        Ok((sealed(format!("{} - tat ca dinh dang.zip", self.stem), files)?, failed))
    }
}

impl App {
    pub(super) fn export_doc_as(&self, ending: &str) {
        let id = self.desk.current.borrow().clone();
        if ending == ALL {
            return self.make(
                move |core, content, stem| {
                    let source = Source { core, id: &id, stem, content };
                    source.bundle().map(|(file, failed)| (file, failed, BUNDLE.len()))
                },
                |app, (file, failed, total)| {
                    if !failed.is_empty() {
                        let labels: Vec<String> = failed.iter().map(|label| app.text.t(label)).collect();
                        app.tell(&app.text.fill(PARTLY_MADE, &[&(total - failed.len()).to_string(), &labels.join(", ")]));
                    }
                    app.save_made(file);
                },
            );
        }
        let ending = ending.to_owned();
        self.make(move |core, content, stem| Source { core, id: &id, stem, content }.make(&ending), Self::save_made);
    }
}

pub(super) fn known(error: &str) -> Option<&'static str> {
    [NO_TABLES, NOTHING_MADE].into_iter().find(|known| *known == error)
}

#[cfg(test)]
#[path = "doc_export_tests.rs"]
mod tests;
