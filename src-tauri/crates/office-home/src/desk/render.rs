use office_doc::{Opened as OpenedDoc, Plain, Printout};
use office_paint::{Bitmap, Color, Fonts, Rect, Surface, Tape, TextOptions, TextStyle};
use office_print::{PdfWriter, Placed, PRINT_SCALE};
use office_slide::{print_slide, slide_size, Opened as OpenedDeck, Painter, Pictures};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const PICTURE_SCALE: f32 = 2.0;
const PAPER: (f32, f32) = (794.0, 1123.0);
const MARGIN: f32 = 48.0;
const GAP: f32 = 23.0;
const NOTES_SIZE: f32 = 14.0;
const NOTES_GAP: f32 = 8.0;
const NOTES_LINE: f32 = 1.5;
const FRAME: Color = Color::rgb(0xcb, 0xd5, 0xe1);
const INK: Color = Color::rgb(0x1e, 0x24, 0x30);

type Named = (String, Vec<u8>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Layout {
    Full,
    Notes,
    Handout(usize, usize),
}

pub(crate) struct DeckPrint {
    pub layout: Layout,
    pub with_hidden: bool,
    pub notes_title: String,
    pub no_notes: String,
}

fn told(error: impl ToString) -> String {
    error.to_string()
}

fn opened_doc(content: &[u8]) -> Result<Box<office_doc::Document>, String> {
    match office_doc::Document::open(content).map_err(told)? {
        OpenedDoc::Ready(document) => Ok(document),
        OpenedDoc::NeedsFullEditor(missing) => Err(format!("{missing:?}")),
    }
}

fn opened_deck(content: &[u8]) -> Result<Box<office_slide::Document>, String> {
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

fn sheet_of(size: (f32, f32)) -> Bitmap {
    let mut sheet = Bitmap::new((size.0 * PICTURE_SCALE).round() as u32, (size.1 * PICTURE_SCALE).round() as u32);
    sheet.surface(PICTURE_SCALE).fill(Rect::new(0.0, 0.0, size.0, size.1), Color::WHITE);
    sheet
}

fn recorded(size: (f32, f32), draw: impl FnOnce(&mut Surface) -> Result<(), String>) -> Result<Tape, String> {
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

pub(crate) fn doc_pictures(content: &[u8], title: &str) -> Result<Named, String> {
    let (document, mut fonts) = (opened_doc(content)?, Fonts::new());
    let mut printout = Printout::new(&document, &mut fonts, title, PICTURE_SCALE);
    let mut pages = Vec::new();
    for page in 0..printout.pages() {
        let mut sheet = sheet_of(printout.size());
        printout.paint(&mut fonts, &mut sheet.surface(PICTURE_SCALE), page);
        pages.push((format!("{title} - {}.png", page + 1), png_of(&sheet)?));
    }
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

pub(crate) fn slide_picture(content: &[u8], index: usize) -> Result<Vec<u8>, String> {
    let document = opened_deck(content)?;
    let mut sheet = sheet_of(slide_size(&document));
    let (mut fonts, mut pictures) = (Fonts::new(), Pictures::default());
    print_slide(&mut Painter { document: &document, fonts: &mut fonts, pictures: &mut pictures, surface: &mut sheet.surface(PICTURE_SCALE) }, index).map_err(told)?;
    png_of(&sheet)
}

struct Binder<'a> {
    document: &'a office_slide::Document,
    fonts: Fonts,
    pictures: Pictures,
    writer: PdfWriter,
}

impl Binder<'_> {
    fn slide(&mut self, index: usize) -> Result<Tape, String> {
        recorded(slide_size(self.document), |surface| print_slide(&mut Painter { document: self.document, fonts: &mut self.fonts, pictures: &mut self.pictures, surface }, index).map_err(told))
    }

    fn handout(&mut self, indices: &[usize], (columns, rows): (usize, usize)) -> Result<(), String> {
        let size = slide_size(self.document);
        let cell = ((PAPER.0 - 2.0 * MARGIN - GAP * (columns - 1) as f32) / columns as f32, (PAPER.1 - 2.0 * MARGIN - GAP * (rows - 1) as f32) / rows as f32);
        let scale = (cell.0 / size.0).min(cell.1 / size.1);
        let (width, height) = (size.0 * scale, size.1 * scale);
        let mut parts = Vec::new();
        let mut frames = Vec::new();
        for (place, index) in indices.iter().enumerate() {
            let left = MARGIN + (place % columns) as f32 * (cell.0 + GAP) + (cell.0 - width) / 2.0;
            let top = MARGIN + (place / columns) as f32 * (cell.1 + GAP) + (cell.1 - height) / 2.0;
            parts.push(Placed { tape: self.slide(*index)?, at: (left, top), scale });
            frames.push(Rect::new(left, top, width, height));
        }
        let edges = recorded(PAPER, |surface| {
            frames.into_iter().for_each(|frame| surface.frame(frame, 1, FRAME));
            Ok(())
        })?;
        parts.push(Placed { tape: edges, at: (0.0, 0.0), scale: 1.0 });
        self.writer.sheet(PAPER, parts).map_err(told)
    }

    fn notes(&mut self, index: usize, choice: &DeckPrint) -> Result<(), String> {
        let size = slide_size(self.document);
        let scale = (PAPER.0 - 2.0 * MARGIN) / size.0;
        let frame = Rect::new(MARGIN, MARGIN, size.0 * scale, size.1 * scale);
        let notes = self.document.notes(index).map_err(told)?;
        let notes = if notes.trim().is_empty() { choice.no_notes.clone() } else { notes.trim().to_owned() };
        let options = TextOptions { width: Some(frame.width), line_height: Some(NOTES_LINE), ..TextOptions::default() };
        let style = TextStyle { size: NOTES_SIZE, color: INK, ..TextStyle::default() };
        let heading = choice.notes_title.replace("{0}", &(index + 1).to_string());
        let heading = self.fonts.layout(&heading, &TextStyle { bold: true, ..style.clone() }, &[], options, PRINT_SCALE);
        let body = self.fonts.layout(&notes, &style, &[], options, PRINT_SCALE);
        let mut parts = vec![Placed { tape: self.slide(index)?, at: (frame.x, frame.y), scale }];
        let (mut start, mut top) = (0.0, frame.bottom() + GAP);
        loop {
            let room = PAPER.1 - MARGIN - top - if start == 0.0 { heading.height() + NOTES_GAP } else { 0.0 };
            let end = fitting(&body, start, room);
            let words = recorded(PAPER, |surface| {
                let mut top = top;
                if start == 0.0 {
                    surface.frame(frame, 1, FRAME);
                    self.fonts.draw(surface, &heading, MARGIN, top);
                    top += heading.height() + NOTES_GAP;
                }
                surface.push_clip(Rect::new(0.0, top, PAPER.0, end - start));
                self.fonts.draw(surface, &body, MARGIN, top - start);
                surface.pop_clip();
                Ok(())
            })?;
            parts.push(Placed { tape: words, at: (0.0, 0.0), scale: 1.0 });
            self.writer.sheet(PAPER, std::mem::take(&mut parts)).map_err(told)?;
            if end >= body.height() {
                return Ok(());
            }
            (start, top) = (end, MARGIN);
        }
    }
}

fn fitting(body: &office_paint::TextBlock, start: f32, room: f32) -> f32 {
    let bottoms = body.layout().lines().map(|line| line.metrics().block_max_coord / body.scale());
    let end = bottoms.take_while(|bottom| bottom - start <= room).last().unwrap_or(0.0);
    if end > start { end } else { body.height() }
}

pub(crate) fn deck_pdf(content: &[u8], title: &str, choice: &DeckPrint) -> Result<Vec<u8>, String> {
    let document = opened_deck(content)?;
    let shown: Vec<usize> = (0..document.slide_count()).filter(|index| choice.with_hidden || !document.is_slide_hidden(*index)).collect();
    let mut binder = Binder { document: &document, fonts: Fonts::new(), pictures: Pictures::default(), writer: PdfWriter::new(title) };
    match choice.layout {
        Layout::Full => {
            for index in shown {
                let tape = binder.slide(index)?;
                binder.writer.page(slide_size(&document), tape).map_err(told)?;
            }
        }
        Layout::Notes => {
            for index in shown {
                binder.notes(index, choice)?;
            }
        }
        Layout::Handout(columns, rows) => {
            for indices in shown.chunks(columns * rows) {
                binder.handout(indices, (columns, rows))?;
            }
        }
    }
    binder.writer.finish().map_err(told)
}
