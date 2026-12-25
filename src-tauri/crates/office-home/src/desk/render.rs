use office_doc::{encoded, xps, FileFormat, Made, Opened as OpenedDoc, PagePicture, PictureKind, Plain, Printout};
use office_paint::{Bitmap, Color, Fonts, Rect, Surface, Tape};
use office_print::{PdfWriter, PRINT_SCALE};
use office_slide::{print_slide, slide_size, Opened as OpenedDeck, Painter, Pictures};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const PICTURE_SCALE: f32 = 2.0;
const XPS_SCALE: f32 = 2.5;

pub(super) type Named = (String, Vec<u8>);

pub(super) fn told(error: impl ToString) -> String {
    error.to_string()
}

fn opened_doc(content: &[u8]) -> Result<Box<office_doc::Document>, String> {
    match office_doc::Document::open(content).map_err(told)? {
        OpenedDoc::Ready(document) => Ok(document),
        OpenedDoc::NeedsFullEditor(missing) => Err(format!("{missing:?}")),
    }
}

pub(super) fn opened_deck(content: &[u8]) -> Result<Box<office_slide::Document>, String> {
    match office_slide::Document::open(content).map_err(told)? {
        OpenedDeck::Ready(document) => Ok(document),
        OpenedDeck::NeedsFullEditor(missing) => Err(format!("{missing:?}")),
    }
}

pub(crate) fn zipped(files: &[Named]) -> Result<Vec<u8>, String> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (name, file) in files {
        archive.start_file(name.as_str(), options).map_err(told)?;
        archive.write_all(file).map_err(told)?;
    }
    Ok(archive.finish().map_err(told)?.into_inner())
}

pub(crate) fn png_of(bitmap: &Bitmap) -> Result<Vec<u8>, String> {
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, bitmap.width(), bitmap.height());
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().map_err(told)?.write_image_data(bitmap.pixels()).map_err(told)?;
    Ok(file)
}

fn sheet_of(size: (f32, f32), scale: f32) -> Bitmap {
    let mut sheet = Bitmap::new((size.0 * scale).round() as u32, (size.1 * scale).round() as u32);
    sheet.surface(scale).fill(Rect::new(0.0, 0.0, size.0, size.1), Color::WHITE);
    sheet
}

pub(super) fn recorded(size: (f32, f32), draw: impl FnOnce(&mut Surface) -> Result<(), String>) -> Result<Tape, String> {
    let mut tape = Tape::default();
    draw(&mut Surface::recording(&mut tape, size.0, size.1, PRINT_SCALE))?;
    Ok(tape)
}

pub(crate) fn doc_pdf(content: &[u8], title: &str) -> Result<Vec<u8>, String> {
    let (document, mut fonts) = (opened_doc(content)?, Fonts::new());
    let mut printout = Printout::new(&document, &mut fonts, title, PRINT_SCALE);
    let (size, mut writer) = (printout.size(), PdfWriter::new(title));
    for page in 0..printout.pages() {
        let tape = recorded(size, |surface| {
            printout.paint(&mut fonts, surface, page);
            Ok(())
        })?;
        writer.page(size, tape).map_err(told)?;
    }
    writer.finish().map_err(told)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PageKind {
    Png,
    Jpeg,
    Webp,
}

impl PageKind {
    pub fn ending(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
        }
    }

    fn encode(self, page: &Bitmap) -> Result<Vec<u8>, String> {
        match self {
            Self::Png => png_of(page),
            Self::Jpeg => encoded(page, PictureKind::Jpeg),
            Self::Webp => encoded(page, PictureKind::Webp),
        }
    }
}

fn each_page<T>(content: &[u8], (title, scale): (&str, f32), mut done: impl FnMut(&Bitmap, (f32, f32)) -> Result<T, String>) -> Result<Vec<T>, String> {
    let (document, mut fonts) = (opened_doc(content)?, Fonts::new());
    let mut printout = Printout::new(&document, &mut fonts, title, scale);
    let (size, pages) = (printout.size(), printout.pages());
    let paint = |page: usize| {
        let mut sheet = sheet_of(size, scale);
        printout.paint(&mut fonts, &mut sheet.surface(scale), page);
        done(&sheet, size)
    };
    (0..pages).map(paint).collect()
}

pub(super) fn doc_pages(content: &[u8], title: &str, kind: PageKind) -> Result<Vec<Vec<u8>>, String> {
    each_page(content, (title, PICTURE_SCALE), |page, _| kind.encode(page))
}

pub(super) fn doc_xps(content: &[u8], title: &str) -> Result<Vec<Named>, String> {
    let mut paper = (0.0, 0.0);
    let pages = each_page(content, (title, XPS_SCALE), |page, size| {
        paper = size;
        Ok(PagePicture { jpeg: encoded(page, PictureKind::Jpeg)?, pixels: (page.width(), page.height()) })
    })?;
    Ok(xps(pages, paper))
}

pub(super) fn doc_made(content: &[u8], title: &str, format: FileFormat) -> Result<Made, String> {
    Ok(format.write(opened_doc(content)?.as_ref(), &mut Fonts::new(), title))
}

fn bundled(mut pages: Vec<Named>, title: &str) -> Result<Named, String> {
    match pages.pop() {
        Some((_, only)) if pages.is_empty() => Ok((format!("{title}.png"), only)),
        Some(last) => {
            pages.push(last);
            Ok((format!("{title} - png.zip"), zipped(&pages)?))
        }
        None => Err("the document has no page".to_owned()),
    }
}

pub(crate) fn doc_plain(content: &[u8], title: &str, plain: Plain) -> Result<Vec<u8>, String> {
    Ok(plain.write(opened_doc(content)?.as_ref(), &mut Fonts::new(), title).into_bytes())
}

pub(super) fn painted_slide(painter: (&office_slide::Document, &mut Fonts, &mut Pictures), index: usize) -> Result<Vec<u8>, String> {
    let (document, fonts, pictures) = painter;
    let mut sheet = sheet_of(slide_size(document), PICTURE_SCALE);
    print_slide(&mut Painter { document, fonts, pictures, surface: &mut sheet.surface(PICTURE_SCALE) }, index).map_err(told)?;
    png_of(&sheet)
}

pub(crate) fn slide_picture(content: &[u8], index: usize) -> Result<Vec<u8>, String> {
    painted_slide((&*opened_deck(content)?, &mut Fonts::new(), &mut Pictures::default()), index)
}

pub(super) fn slide_pictures(content: &[u8], title: &str) -> Result<Named, String> {
    let document = opened_deck(content)?;
    let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
    let shown = (0..document.slide_count()).filter(|index| !document.is_slide_hidden(*index));
    let pages = shown.map(|index| Ok((format!("{title} - {}.png", index + 1), painted_slide((&*document, &mut fonts, &mut pictures), index)?)));
    bundled(pages.collect::<Result<_, String>>()?, title)
}
