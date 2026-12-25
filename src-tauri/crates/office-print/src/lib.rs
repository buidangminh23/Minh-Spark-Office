mod draw;
mod picture;
mod system;

use draw::Pen;
use krilla::action::{Action, LinkAction};
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::geom::{Rect, Transform};
use krilla::metadata::Metadata;
use krilla::page::PageSettings;
use krilla::Document;
use office_paint::Tape;
use std::fmt;

pub use system::{print, Job, Outcome};

const POINTS_PER_PIXEL: f32 = 0.75;
const PRODUCER: &str = "Office 23";
pub const PRINT_SCALE: f32 = 3.0;

#[derive(Debug)]
pub enum PrintError {
    Page,
    Font,
    NoPrinter,
    Failed(String),
}

impl fmt::Display for PrintError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Page => formatter.write_str("the page has no size"),
            Self::Font => formatter.write_str("a font cannot be put in the file"),
            Self::NoPrinter => formatter.write_str("no printer is available"),
            Self::Failed(reason) => formatter.write_str(reason),
        }
    }
}

impl std::error::Error for PrintError {}

pub struct Placed {
    pub tape: Tape,
    pub at: (f32, f32),
    pub scale: f32,
}

pub struct PdfWriter {
    document: Document,
    pen: Pen,
}

impl PdfWriter {
    pub fn new(title: &str) -> Self {
        let mut document = Document::new();
        document.set_metadata(Metadata::new().title(title.to_owned()).creator(PRODUCER.to_owned()));
        Self { document, pen: Pen::default() }
    }

    pub fn page(&mut self, size: (f32, f32), tape: Tape) -> Result<(), PrintError> {
        self.sheet(size, vec![Placed { tape, at: (0.0, 0.0), scale: 1.0 }])
    }

    pub fn sheet(&mut self, size: (f32, f32), parts: Vec<Placed>) -> Result<(), PrintError> {
        let settings = PageSettings::from_wh(size.0 * POINTS_PER_PIXEL, size.1 * POINTS_PER_PIXEL).ok_or(PrintError::Page)?;
        let mut page = self.document.start_page_with(settings);
        for Placed { tape, at, scale } in &parts {
            let scale = scale * POINTS_PER_PIXEL;
            for (area, address) in &tape.links {
                let (left, top) = (at.0 * POINTS_PER_PIXEL + area.x * scale, at.1 * POINTS_PER_PIXEL + area.y * scale);
                let Some(rect) = Rect::from_xywh(left, top, area.width * scale, area.height * scale) else { continue };
                let action = Action::Link(LinkAction::new(address.clone()));
                page.add_annotation(Annotation::new_link(LinkAnnotation::new(rect, Target::Action(action)), None));
            }
        }
        let mut surface = page.surface();
        let mut drawn = Ok(());
        for Placed { tape, at, scale } in parts {
            let scale = scale * POINTS_PER_PIXEL;
            surface.push_transform(&Transform::from_row(scale, 0.0, 0.0, scale, at.0 * POINTS_PER_PIXEL, at.1 * POINTS_PER_PIXEL));
            drawn = drawn.and(self.pen.draw(&mut surface, tape.marks));
            surface.pop();
        }
        surface.finish();
        page.finish();
        drawn
    }

    pub fn finish(self) -> Result<Vec<u8>, PrintError> {
        self.document.finish().map_err(|error| PrintError::Failed(format!("{error:?}")))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use office_paint::tiny_skia::Transform as Turn;
    use office_paint::{Bitmap, Color, Fonts, Rect as Area, Surface, TextOptions, TextStyle};
    use std::sync::Arc;

    pub fn sample() -> Vec<u8> {
        let mut fonts = Fonts::new();
        let mut writer = PdfWriter::new("Báo cáo");
        for text in ["Báo cáo hoạt động quý", "Trang thứ hai"] {
            let mut tape = Tape::default();
            let mut surface = Surface::recording(&mut tape, 794.0, 1123.0, PRINT_SCALE);
            let style = TextStyle { size: 24.0, bold: true, italic: true, underline: true, color: Color::rgb(200, 0, 0), ..TextStyle::default() };
            let block = fonts.layout(text, &style, &[], TextOptions::default(), PRINT_SCALE);
            surface.push_clip(Area::new(0.0, 0.0, 700.0, 500.0));
            surface.fill(Area::new(90.0, 200.0, 100.0, 50.0), Color::rgb(0, 0, 255));
            fonts.draw(&mut surface, &block, 96.0, 96.0);
            surface.pop_clip();
            let mut picture = Bitmap::new(10, 10);
            picture.surface(1.0).fill(Area::new(0.0, 0.0, 10.0, 10.0), Color::rgb(0, 128, 0));
            surface.image(&picture, Area::new(300.0, 200.0, 100.0, 50.0), Turn::identity(), 1.0);
            surface.link(Area::new(96.0, 96.0, 200.0, 30.0), "https://example.com/");
            writer.page((794.0, 1123.0), tape).unwrap();
        }
        writer.finish().unwrap()
    }

    #[test]
    fn letters_can_be_read_back_from_the_file() {
        let texts = office_pdf::page_texts(Arc::new(sample()), &[0, 1]).unwrap();
        assert_eq!(texts.iter().map(|text| text.trim()).collect::<Vec<_>>(), ["Báo cáo hoạt động quý", "Trang thứ hai"]);
    }
}
