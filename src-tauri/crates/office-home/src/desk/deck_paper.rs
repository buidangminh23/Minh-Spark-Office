use super::render::{opened_deck, recorded, told};
use office_paint::{Alignment, Color, Fonts, Rect, Tape, TextBlock, TextOptions, TextStyle};
use office_print::{PdfWriter, Placed, PRINT_SCALE};
use office_slide::{print_slide, slide_size, Document, HandoutMaster, NotesMaster, Painter, Pictures};

const PAPER: (f32, f32) = (794.0, 1123.0);
const MARGIN: f32 = 48.0;
const GAP: f32 = 23.0;
const NOTES_SIZE: f32 = 14.0;
const NOTES_GAP: f32 = 8.0;
const NOTES_LINE: f32 = 1.5;
const EDGE_SIZE: f32 = 12.0;
const EDGE_GAP: f32 = 14.0;
const POINT: f32 = 4.0 / 3.0;
const LARGEST_SHARE: f32 = 0.55;
const FRAME: Color = Color::rgb(0xcb, 0xd5, 0xe1);
const INK: Color = Color::rgb(0x1e, 0x24, 0x30);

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

#[derive(Default)]
struct Corners {
    top: (String, String),
    bottom: (String, String),
}

struct Binder<'a> {
    document: &'a Document,
    fonts: Fonts,
    pictures: Pictures,
    writer: PdfWriter,
    paper: (f32, f32),
}

struct NotePage {
    slide: Vec<Placed>,
    frame: Option<Rect>,
    heading: TextBlock,
    body: TextBlock,
    corners: Corners,
}

fn paper_of(is_landscape: bool) -> (f32, f32) {
    if is_landscape { (PAPER.1, PAPER.0) } else { PAPER }
}

fn handout_corners(master: Option<&HandoutMaster>, page: usize) -> Corners {
    let Some(master) = master else { return Corners::default() };
    let date = if master.shows_date { office_slide::today(office_slide::DEFAULT_DATE) } else { String::new() };
    let number = if master.shows_number { page.to_string() } else { String::new() };
    Corners { top: (master.header.clone(), date), bottom: (master.footer.clone(), number) }
}

fn fitting(body: &TextBlock, start: f32, room: f32) -> f32 {
    let bottoms = body.layout().lines().map(|line| line.metrics().block_max_coord / body.scale());
    let end = bottoms.take_while(|bottom| bottom - start <= room).last().unwrap_or(0.0);
    if end > start { end } else { body.height() }
}

impl Binder<'_> {
    fn slide(&mut self, index: usize) -> Result<Tape, String> {
        recorded(slide_size(self.document), |surface| print_slide(&mut Painter { document: self.document, fonts: &mut self.fonts, pictures: &mut self.pictures, surface }, index).map_err(told))
    }

    fn edges(&mut self, corners: &Corners) -> Result<Placed, String> {
        let (wide, high) = self.paper;
        let half = (wide - 2.0 * MARGIN - GAP) / 2.0;
        let style = TextStyle { size: EDGE_SIZE, color: INK, ..TextStyle::default() };
        let right = wide - MARGIN - half;
        let places = [(&corners.top.0, MARGIN, 0.0, Alignment::Start), (&corners.top.1, right, 0.0, Alignment::End), (&corners.bottom.0, MARGIN, high - MARGIN, Alignment::Start), (&corners.bottom.1, right, high - MARGIN, Alignment::End)];
        let tape = recorded(self.paper, |surface| {
            for (text, left, top, align) in places.into_iter().filter(|(text, ..)| !text.is_empty()) {
                let block = self.fonts.layout(text, &style, &[], TextOptions { width: Some(half), align, ..TextOptions::default() }, PRINT_SCALE);
                surface.push_clip(Rect::new(left, top, half, MARGIN));
                self.fonts.draw(surface, &block, left, top + EDGE_GAP);
                surface.pop_clip();
            }
            Ok(())
        })?;
        Ok(Placed { tape, at: (0.0, 0.0), scale: 1.0 })
    }

    fn handout(&mut self, indices: &[usize], (columns, rows): (usize, usize), corners: &Corners) -> Result<(), String> {
        let size = slide_size(self.document);
        let cell = ((self.paper.0 - 2.0 * MARGIN - GAP * (columns - 1) as f32) / columns as f32, (self.paper.1 - 2.0 * MARGIN - GAP * (rows - 1) as f32) / rows as f32);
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
        let tape = recorded(self.paper, |surface| {
            frames.into_iter().for_each(|frame| surface.frame(frame, 1, FRAME));
            Ok(())
        })?;
        parts.push(Placed { tape, at: (0.0, 0.0), scale: 1.0 });
        parts.push(self.edges(corners)?);
        self.writer.sheet(self.paper, parts).map_err(told)
    }

    fn note_page(&mut self, index: usize, master: Option<&NotesMaster>, choice: &DeckPrint) -> Result<NotePage, String> {
        let size = slide_size(self.document);
        let room = (self.paper.0 - 2.0 * MARGIN, (self.paper.1 - 2.0 * MARGIN) * LARGEST_SHARE);
        let scale = (room.0 / size.0).min(room.1 / size.1);
        let frame = Rect::new((self.paper.0 - size.0 * scale) / 2.0, MARGIN, size.0 * scale, size.1 * scale);
        let frame = master.is_none_or(|master| master.shows_slide).then_some(frame);
        let slide = frame.map(|frame| Ok::<_, String>(Placed { tape: self.slide(index)?, at: (frame.x, frame.y), scale })).transpose()?;
        let notes = self.document.notes(index).map_err(told)?;
        let notes = if notes.trim().is_empty() { choice.no_notes.as_str() } else { notes.trim() };
        let options = TextOptions { width: Some(room.0), line_height: Some(NOTES_LINE), ..TextOptions::default() };
        let style = TextStyle { size: master.map_or(NOTES_SIZE, |master| master.size as f32 * POINT), color: INK, ..TextStyle::default() };
        let heading = choice.notes_title.replace("{0}", &(index + 1).to_string());
        let heading = self.fonts.layout(&heading, &TextStyle { bold: true, ..style.clone() }, &[], options, PRINT_SCALE);
        let body = self.fonts.layout(notes, &style, &[], options, PRINT_SCALE);
        let (header, footer) = self.document.notes_edges();
        let number = if master.is_some_and(|master| master.shows_number) { (index + 1).to_string() } else { String::new() };
        Ok(NotePage { slide: slide.into_iter().collect(), frame, heading, body, corners: Corners { top: (header, String::new()), bottom: (footer, number) } })
    }

    fn notes(&mut self, NotePage { slide: mut parts, frame, heading, body, corners }: NotePage) -> Result<(), String> {
        let (mut start, mut top) = (0.0, frame.map_or(MARGIN, |frame| frame.bottom() + GAP));
        loop {
            let above = if start == 0.0 { heading.height() + NOTES_GAP } else { 0.0 };
            let end = fitting(&body, start, self.paper.1 - MARGIN - top - above);
            let tape = recorded(self.paper, |surface| {
                if start == 0.0 {
                    frame.into_iter().for_each(|frame| surface.frame(frame, 1, FRAME));
                    self.fonts.draw(surface, &heading, MARGIN, top);
                }
                surface.push_clip(Rect::new(0.0, top + above, self.paper.0, end - start));
                self.fonts.draw(surface, &body, MARGIN, top + above - start);
                surface.pop_clip();
                Ok(())
            })?;
            parts.push(Placed { tape, at: (0.0, 0.0), scale: 1.0 });
            parts.push(self.edges(&corners)?);
            self.writer.sheet(self.paper, std::mem::take(&mut parts)).map_err(told)?;
            if end >= body.height() {
                return Ok(());
            }
            (start, top) = (end, MARGIN);
        }
    }

    fn bind(&mut self, shown: &[usize], choice: &DeckPrint) -> Result<(), String> {
        match choice.layout {
            Layout::Full => {
                for index in shown {
                    let tape = self.slide(*index)?;
                    self.writer.page(slide_size(self.document), tape).map_err(told)?;
                }
            }
            Layout::Notes => self.bind_notes(shown, choice)?,
            Layout::Handout(columns, rows) => self.bind_handouts(shown, (columns, rows))?,
        }
        Ok(())
    }

    fn bind_notes(&mut self, shown: &[usize], choice: &DeckPrint) -> Result<(), String> {
        let master = self.document.notes_master();
        self.paper = paper_of(master.as_ref().is_some_and(|master| master.is_landscape));
        for index in shown {
            let page = self.note_page(*index, master.as_ref(), choice)?;
            self.notes(page)?;
        }
        Ok(())
    }

    fn bind_handouts(&mut self, shown: &[usize], (columns, rows): (usize, usize)) -> Result<(), String> {
        let master = self.document.handout_master();
        let is_landscape = master.as_ref().is_some_and(|master| master.is_landscape);
        self.paper = paper_of(is_landscape);
        let grid = if is_landscape { (rows, columns) } else { (columns, rows) };
        for (page, indices) in shown.chunks(columns * rows).enumerate() {
            self.handout(indices, grid, &handout_corners(master.as_ref(), page + 1))?;
        }
        Ok(())
    }
}

pub(crate) fn deck_pdf(content: &[u8], title: &str, choice: &DeckPrint) -> Result<Vec<u8>, String> {
    let document = opened_deck(content)?;
    let shown: Vec<usize> = (0..document.slide_count()).filter(|index| choice.with_hidden || !document.is_slide_hidden(*index)).collect();
    let mut binder = Binder { document: &document, fonts: Fonts::new(), pictures: Pictures::default(), writer: PdfWriter::new(title), paper: PAPER };
    binder.bind(&shown, choice)?;
    binder.writer.finish().map_err(told)
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_pdf::page_texts;
    use std::sync::Arc;

    const NOTES: &str = "Nói chậm phần này";

    fn opened() -> Box<Document> {
        let content = crate::desk::Paper::blank(office_core::FileKind::Slide, "Mẫu.pptx").unwrap().bytes().unwrap();
        let mut document = opened_deck(&content).unwrap();
        document.set_notes(0, NOTES).unwrap();
        document
    }

    fn printed(document: &Document, layout: Layout) -> (String, (f32, f32)) {
        let choice = DeckPrint { layout, with_hidden: true, notes_title: "Ghi chú · Trang chiếu {0}".into(), no_notes: "Không có ghi chú.".into() };
        let file = deck_pdf(&document.bytes().unwrap(), "Mẫu", &choice).unwrap();
        let size = office_pdf::Document::from_file(file.clone()).unwrap().pages()[0];
        (page_texts(Arc::new(file), &[0]).unwrap().concat(), size)
    }

    #[test]
    fn handouts_follow_the_handout_master() {
        let mut document = opened();
        let today = office_slide::today(office_slide::DEFAULT_DATE);
        let (plain, upright) = printed(&document, Layout::Handout(1, 3));
        assert!(upright.0 < upright.1 && !plain.contains(&today));
        let master = HandoutMaster { is_landscape: true, header: "Công ty A".into(), footer: "Lưu hành nội bộ".into(), ..document.handout_draft() };
        document.set_handout_master(&master).unwrap();
        let (words, lying) = printed(&document, Layout::Handout(1, 3));
        assert!(lying.0 > lying.1 && ["Công ty A", "Lưu hành nội bộ", &today].iter().all(|text| words.contains(text)), "{words}");
        document.set_handout_master(&HandoutMaster { shows_date: false, ..master }).unwrap();
        assert!(!printed(&document, Layout::Handout(1, 3)).0.contains(&today));
    }

    #[test]
    fn notes_pages_follow_the_notes_master() {
        let mut document = opened();
        let master = NotesMaster { is_landscape: true, header: "Đầu trang mẫu".into(), footer: "Chân trang mẫu".into(), shows_slide: false, size: 20, ..document.notes_draft() };
        document.set_notes_master(&master).unwrap();
        let (words, lying) = printed(&document, Layout::Notes);
        assert!(lying.0 > lying.1 && ["Đầu trang mẫu", "Chân trang mẫu", NOTES].iter().all(|text| words.contains(text)), "{words}");
        let choice = DeckPrint { layout: Layout::Notes, with_hidden: true, notes_title: "{0}".into(), no_notes: String::new() };
        let mut binder = Binder { document: &document, fonts: Fonts::new(), pictures: Pictures::default(), writer: PdfWriter::new(""), paper: paper_of(true) };
        let bare = binder.note_page(0, Some(&master), &choice).unwrap();
        let full = binder.note_page(0, None, &choice).unwrap();
        assert!(bare.frame.is_none() && bare.slide.is_empty() && bare.body.height() > full.body.height());
        assert!(full.frame.is_some_and(|frame| frame.height <= paper_of(true).1 * LARGEST_SHARE));
    }
}
