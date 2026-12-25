use crate::text;
use hayro::hayro_interpret::font::{FallbackFontQuery, FontData, FontQuery};
use hayro::hayro_interpret::util::TransformExt;
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::Affine;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::vello_cpu::{Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit};
use hayro::{render_into, RenderCache, RenderSettings};
use office_paint::Fonts;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};

const PICTURES_PER_CACHE: usize = 24;
const STACK: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Turn {
    #[default]
    None,
    Right,
    Half,
    Left,
}

impl Turn {
    pub fn right(self) -> Self {
        match self {
            Self::None => Self::Right,
            Self::Right => Self::Half,
            Self::Half => Self::Left,
            Self::Left => Self::None,
        }
    }

    pub fn left(self) -> Self {
        self.right().right().right()
    }

    pub fn size(self, (width, height): (f32, f32)) -> (f32, f32) {
        if matches!(self, Self::Right | Self::Left) { (height, width) } else { (width, height) }
    }

    fn affine(self, (width, height): (f64, f64)) -> Affine {
        match self {
            Self::None => Affine::IDENTITY,
            Self::Right => Affine::new([0.0, 1.0, -1.0, 0.0, height, 0.0]),
            Self::Half => Affine::new([-1.0, 0.0, 0.0, -1.0, width, height]),
            Self::Left => Affine::new([0.0, -1.0, 1.0, 0.0, 0.0, width]),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Area {
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

impl Area {
    pub fn right(&self) -> u32 {
        self.left + self.width
    }

    pub fn bottom(&self) -> u32 {
        self.top + self.height
    }

    pub fn holds(&self, other: &Self) -> bool {
        self.left <= other.left && self.top <= other.top && self.right() >= other.right() && self.bottom() >= other.bottom()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Request {
    pub page: usize,
    pub width: u32,
    pub height: u32,
    pub turn: Turn,
    pub area: Area,
}

pub struct Picture {
    pub request: Request,
    pub pixels: Vec<u8>,
}

#[derive(Default)]
struct Queue {
    wanted: Vec<Request>,
    closed: bool,
}

#[derive(Default)]
struct Desk {
    queue: Mutex<Queue>,
    called: Condvar,
}

impl Desk {
    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn next(&self) -> Option<Request> {
        let mut queue = self.lock();
        loop {
            if queue.closed {
                return None;
            }
            if !queue.wanted.is_empty() {
                return Some(queue.wanted.remove(0));
            }
            queue = self.called.wait(queue).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

pub struct Studio {
    desk: Arc<Desk>,
}

impl Studio {
    pub fn new(file: Arc<Vec<u8>>, deliver: impl Fn(Request, Option<Picture>) + Send + 'static) -> std::io::Result<Self> {
        let desk = Arc::new(Desk::default());
        let working = Arc::clone(&desk);
        std::thread::Builder::new().name("pdf-pages".into()).stack_size(STACK).spawn(move || paint_pages(&working, file, deliver))?;
        Ok(Self { desk })
    }

    pub fn want(&self, wanted: Vec<Request>) {
        self.desk.lock().wanted = wanted;
        self.desk.called.notify_one();
    }
}

impl Drop for Studio {
    fn drop(&mut self) {
        self.desk.lock().closed = true;
        self.desk.called.notify_one();
    }
}

fn paint_pages(desk: &Desk, file: Arc<Vec<u8>>, deliver: impl Fn(Request, Option<Picture>)) {
    let Ok(pdf) = Pdf::new(file) else { return };
    let settings = settings();
    let mut cache = RenderCache::new();
    let mut painted = 0;
    while let Some(request) = desk.next() {
        let picture = catch_unwind(AssertUnwindSafe(|| paint(&pdf, &cache, &settings, request))).ok().flatten();
        painted += 1;
        if picture.is_none() || painted % PICTURES_PER_CACHE == 0 {
            cache = RenderCache::new();
        }
        deliver(request, picture);
    }
}

fn system_font(fonts: &Mutex<Option<Fonts>>, query: &FallbackFontQuery) -> Option<(FontData, u32)> {
    let named = query.font_family.as_deref().or(query.font_name.as_deref()).or(query.post_script_name.as_deref())?;
    let family = named.split([',', '-']).next()?.trim_end_matches("PSMT").trim_end_matches("MT").trim_end_matches("PS");
    let mut fonts = fonts.lock().unwrap_or_else(PoisonError::into_inner);
    let (data, index) = fonts.get_or_insert_with(Fonts::new).file_of(family, query.is_bold, query.is_italic)?;
    Some((Arc::new(data), index))
}

pub(crate) fn settings() -> InterpreterSettings {
    let fonts = Mutex::new(None);
    InterpreterSettings {
        font_resolver: Arc::new(move |query| match query {
            FontQuery::Standard(font) => Some(font.get_font_data()),
            FontQuery::Fallback(query) => system_font(&fonts, query).or_else(|| Some(query.pick_standard_font().get_font_data())),
        }),
        ..InterpreterSettings::default()
    }
}

fn paint<'a>(pdf: &'a Pdf, cache: &RenderCache<'a>, settings: &InterpreterSettings, request: Request) -> Option<Picture> {
    let page = pdf.pages().get(request.page)?;
    let (width, height) = page.render_dimensions();
    let (seen_width, seen_height) = request.turn.size((width, height));
    let area = request.area;
    let mut context = RenderContext::new(u16::try_from(area.width).ok()?, u16::try_from(area.height).ok()?);
    let scale = Affine::scale_non_uniform(f64::from(request.width) / f64::from(seen_width), f64::from(request.height) / f64::from(seen_height));
    let shift = Affine::translate((-f64::from(area.left), -f64::from(area.top)));
    let transform = shift * scale * request.turn.affine((f64::from(width), f64::from(height))) * page.initial_transform(true).to_kurbo();
    render_into(page, cache, settings, &RenderSettings::default(), &mut context, transform);
    context.flush();
    let mut pixmap = Pixmap::new(context.width(), context.height());
    let clear = RasterizerSettings { target_init: TargetInit::Clear(WHITE), ..RasterizerSettings::default() };
    context.render_with(&mut pixmap, &mut Resources::default(), clear);
    Some(Picture { request, pixels: pixmap.data_as_u8_slice().to_vec() })
}

pub struct PageSource<'a> {
    pdf: &'a Pdf,
    cache: RenderCache<'a>,
    settings: InterpreterSettings,
}

impl PageSource<'_> {
    pub fn count(&self) -> usize {
        self.pdf.pages().len()
    }

    pub fn size(&self, page: usize) -> Option<(f32, f32)> {
        self.pdf.pages().get(page).map(|page| page.render_dimensions())
    }

    pub fn paint(&self, request: Request) -> Option<Picture> {
        catch_unwind(AssertUnwindSafe(|| paint(self.pdf, &self.cache, &self.settings, request))).ok().flatten()
    }
}

pub fn with_pages<T>(file: Arc<Vec<u8>>, work: impl FnOnce(&PageSource) -> T) -> Result<T, crate::PdfError> {
    let pdf = Pdf::new(file).map_err(|_| crate::PdfError::Unreadable)?;
    Ok(work(&PageSource { pdf: &pdf, cache: RenderCache::new(), settings: settings() }))
}

pub fn page_texts(file: Arc<Vec<u8>>, pages: &[usize]) -> Result<Vec<String>, crate::PdfError> {
    let pdf = Pdf::new(file).map_err(|_| crate::PdfError::Unreadable)?;
    let settings = settings();
    let read = |index: &usize| {
        let page = pdf.pages().get(*index).ok_or(crate::PdfError::NoSuchPage(index + 1))?;
        catch_unwind(AssertUnwindSafe(|| text::of_page(&pdf, page, &settings))).map_err(|_| crate::PdfError::Unreadable)
    };
    pages.iter().map(read).collect()
}

pub fn paint_page(file: Arc<Vec<u8>>, page: usize, dots_per_inch: f32) -> Result<Picture, crate::PdfError> {
    let pdf = Pdf::new(file).map_err(|_| crate::PdfError::Unreadable)?;
    let (width, height) = pdf.pages().get(page).ok_or(crate::PdfError::NoSuchPage(page + 1))?.render_dimensions();
    let pixels = |points: f32| (points * dots_per_inch / 72.0).round().clamp(1.0, f32::from(u16::MAX)) as u32;
    let (width, height) = (pixels(width), pixels(height));
    let request = Request { page, width, height, turn: Turn::None, area: Area { left: 0, top: 0, width, height } };
    catch_unwind(AssertUnwindSafe(|| paint(&pdf, &RenderCache::new(), &settings(), request))).ok().flatten().ok_or(crate::PdfError::Unreadable)
}
