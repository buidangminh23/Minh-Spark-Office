use super::{Done, Job, Outcome};
use crate::PrintError;
use office_pdf::{with_pages, Area, PageSource, Request, Turn};
use std::ffi::c_void;
use std::ops::Range;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HGLOBAL, HWND};
use windows::Win32::Graphics::Gdi::{
    DeleteDC, GetDeviceCaps, ResetDCW, StretchDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DEVMODEW, DIB_RGB_COLORS, DM_ORIENTATION, GET_DEVICE_CAPS_INDEX, HDC, HORZRES, LOGPIXELSX,
    PHYSICALHEIGHT, PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY, VERTRES,
};
use windows::Win32::Storage::Xps::{AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows::Win32::UI::Controls::Dialogs::{CommDlgExtendedError, PrintDlgW, PDERR_NODEFAULTPRN, PDERR_NODEVICES, PD_NOSELECTION, PD_PAGENUMS, PD_RETURNDC, PD_USEDEVMODECOPIESANDCOLLATE, PRINTDLGW};

const POINTS_PER_INCH: f32 = 72.0;
const MOST_DOTS: f32 = 300.0;
const BAND_ROWS: u32 = 512;
const BYTES_PER_PIXEL: usize = 4;
const SAME_PAPER: f32 = 9.0;
const PORTRAIT: i16 = 1;
const LANDSCAPE: i16 = 2;
const STACK: usize = 16 * 1024 * 1024;

pub fn print(job: Job, done: Done) {
    let started = std::thread::Builder::new().name("office-print".to_owned()).stack_size(STACK).spawn(move || {
        let ready = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        done(ask_and_print(&job));
        if ready {
            unsafe { CoUninitialize() };
        }
    });
    if let Err(error) = started {
        eprintln!("The print job cannot start: {error}");
    }
}

fn failed(what: &str) -> PrintError {
    PrintError::Failed(what.to_owned())
}

struct Asked {
    dc: HDC,
    mode: HGLOBAL,
    names: HGLOBAL,
    pages: Range<usize>,
}

impl Drop for Asked {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
            for memory in [self.mode, self.names].into_iter().filter(|memory| !memory.is_invalid()) {
                let _ = GlobalFree(Some(memory));
            }
        }
    }
}

fn ask(window: isize, count: usize) -> Result<Option<Asked>, PrintError> {
    let most = u16::try_from(count).unwrap_or(u16::MAX);
    let mut dialog = PRINTDLGW {
        lStructSize: size_of::<PRINTDLGW>() as u32,
        hwndOwner: HWND(window as *mut c_void),
        Flags: PD_RETURNDC | PD_NOSELECTION | PD_USEDEVMODECOPIESANDCOLLATE,
        nFromPage: 1,
        nToPage: most,
        nMinPage: 1,
        nMaxPage: most,
        nCopies: 1,
        ..PRINTDLGW::default()
    };
    if !unsafe { PrintDlgW(&mut dialog) }.as_bool() {
        return match unsafe { CommDlgExtendedError() } {
            error if error.0 == 0 => Ok(None),
            PDERR_NODEFAULTPRN | PDERR_NODEVICES => Err(PrintError::NoPrinter),
            error => Err(PrintError::Failed(format!("the print dialog reported {:#x}", error.0))),
        };
    }
    let some = dialog.Flags.0 & PD_PAGENUMS.0 != 0;
    let pages = if some { usize::from(dialog.nFromPage.max(1)) - 1..usize::from(dialog.nToPage).min(count) } else { 0..count };
    Ok(Some(Asked { dc: dialog.hDC, mode: dialog.hDevMode, names: dialog.hDevNames, pages }))
}

fn ask_and_print(job: &Job) -> Result<Outcome, PrintError> {
    let count = with_pages(job.file.clone(), |source| source.count()).map_err(|error| PrintError::Failed(format!("{error:?}")))?;
    let Some(asked) = ask(job.window, count)? else { return Ok(Outcome::Cancelled) };
    let sheets = Sheets { dc: asked.dc, mode: asked.mode, wide: None };
    with_pages(job.file.clone(), |source| sheets.send(source, asked.pages.clone(), (&job.title, None))).map_err(|error| PrintError::Failed(format!("{error:?}")))??;
    Ok(Outcome::Sent)
}

struct Sheets {
    dc: HDC,
    mode: HGLOBAL,
    wide: Option<bool>,
}

struct Paper {
    dots: f32,
    whole: (f32, f32),
    offset: (f32, f32),
    usable: (f32, f32),
}

struct Placed {
    left: i32,
    top: i32,
    width: u32,
    height: u32,
}

impl Paper {
    fn of(dc: HDC) -> Self {
        let read = |index: GET_DEVICE_CAPS_INDEX| unsafe { GetDeviceCaps(Some(dc), index) } as f32;
        Self {
            dots: read(LOGPIXELSX).max(1.0),
            whole: (read(PHYSICALWIDTH), read(PHYSICALHEIGHT)),
            offset: (read(PHYSICALOFFSETX), read(PHYSICALOFFSETY)),
            usable: (read(HORZRES), read(VERTRES)),
        }
    }

    fn place(&self, size: (f32, f32)) -> Placed {
        let per_point = self.dots / POINTS_PER_INCH;
        let (width, height) = (size.0 * per_point, size.1 * per_point);
        let near = |own: f32, paper: f32| (own - paper).abs() <= SAME_PAPER * per_point;
        if near(width, self.whole.0) && near(height, self.whole.1) {
            return Placed { left: -self.offset.0 as i32, top: -self.offset.1 as i32, width: width as u32, height: height as u32 };
        }
        let fit = (self.usable.0 / width).min(self.usable.1 / height);
        let (width, height) = (width * fit, height * fit);
        Placed { left: ((self.usable.0 - width) / 2.0) as i32, top: ((self.usable.1 - height) / 2.0) as i32, width: width as u32, height: height as u32 }
    }
}

impl Sheets {
    fn send(mut self, source: &PageSource, pages: Range<usize>, (title, output): (&str, Option<&HSTRING>)) -> Result<(), PrintError> {
        let title = HSTRING::from(title);
        let info = DOCINFOW { cbSize: size_of::<DOCINFOW>() as i32, lpszDocName: PCWSTR(title.as_ptr()), lpszOutput: output.map_or(PCWSTR::null(), |path| PCWSTR(path.as_ptr())), ..DOCINFOW::default() };
        if let Some(size) = source.size(pages.start) {
            self.turn(size);
        }
        if unsafe { StartDocW(self.dc, &info) } <= 0 {
            return Err(failed("the printer did not accept the document"));
        }
        for page in pages {
            if let Err(error) = self.page(source, page) {
                unsafe { AbortDoc(self.dc) };
                return Err(error);
            }
        }
        if unsafe { EndDoc(self.dc) } > 0 { Ok(()) } else { Err(failed("the printer did not finish the document")) }
    }

    fn turn(&mut self, size: (f32, f32)) {
        let wide = size.0 > size.1;
        if self.wide.replace(wide) == Some(wide) || self.mode.is_invalid() {
            return;
        }
        unsafe {
            let mode = GlobalLock(self.mode).cast::<DEVMODEW>();
            if let Some(settings) = mode.as_mut() {
                settings.dmFields |= DM_ORIENTATION;
                settings.Anonymous1.Anonymous1.dmOrientation = if wide { LANDSCAPE } else { PORTRAIT };
                ResetDCW(self.dc, mode);
                let _ = GlobalUnlock(self.mode);
            }
        }
    }

    fn page(&mut self, source: &PageSource, page: usize) -> Result<(), PrintError> {
        let size = source.size(page).ok_or(PrintError::Page)?;
        self.turn(size);
        if unsafe { StartPage(self.dc) } <= 0 {
            return Err(failed("the printer did not start the page"));
        }
        let paper = Paper::of(self.dc);
        let placed = paper.place(size);
        let shrink = (MOST_DOTS / paper.dots).min(1.0);
        let pixels = |dots: u32| ((dots as f32 * shrink).round() as u32).max(1);
        let (width, height) = (pixels(placed.width), pixels(placed.height));
        for top in (0..height).step_by(BAND_ROWS as usize) {
            let area = Area { left: 0, top, width, height: BAND_ROWS.min(height - top) };
            let picture = source.paint(Request { page, width, height, turn: Turn::None, area }).ok_or_else(|| failed("a page cannot be drawn"))?;
            self.band(&placed, height, area, picture.pixels)?;
        }
        if unsafe { EndPage(self.dc) } > 0 { Ok(()) } else { Err(failed("the printer did not finish the page")) }
    }

    fn band(&self, placed: &Placed, whole: u32, area: Area, mut pixels: Vec<u8>) -> Result<(), PrintError> {
        for pixel in pixels.chunks_exact_mut(BYTES_PER_PIXEL) {
            pixel.swap(0, 2);
        }
        let row = |row: u32| (u64::from(row) * u64::from(placed.height) / u64::from(whole)) as i32;
        let (from, to) = (row(area.top), row(area.bottom()));
        let header = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: area.width as i32,
            biHeight: -(area.height as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..BITMAPINFOHEADER::default()
        };
        let info = BITMAPINFO { bmiHeader: header, ..BITMAPINFO::default() };
        let (width, height) = (area.width as i32, area.height as i32);
        let drawn = unsafe {
            StretchDIBits(self.dc, placed.left, placed.top + from, placed.width as i32, to - from, 0, 0, width, height, Some(pixels.as_ptr().cast()), &info, DIB_RGB_COLORS, SRCCOPY)
        };
        if drawn > 0 { Ok(()) } else { Err(failed("the printer did not take a part of the page")) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::w;
    use windows::Win32::Graphics::Gdi::CreateDCW;

    #[test]
    fn a_page_of_the_same_size_covers_the_paper_and_others_fit() {
        let paper = Paper { dots: 600.0, whole: (4960.0, 7016.0), offset: (100.0, 100.0), usable: (4760.0, 6816.0) };
        let same = paper.place((595.3, 841.9));
        assert_eq!((same.left, same.top), (-100, -100));
        assert!((same.width as i32 - 4960).abs() < 3);
        let slide = paper.place((960.0, 540.0));
        assert!(slide.left == 0 && slide.width == 4760 && slide.top > 1000);
    }

    #[test]
    #[ignore = "prints to a file with Microsoft Print to PDF"]
    fn a_file_reaches_the_printer() {
        let output = std::env::temp_dir().join(format!("office-print-{}.pdf", std::process::id()));
        let dc = unsafe { CreateDCW(None, w!("Microsoft Print to PDF"), None, None) };
        assert!(!dc.is_invalid());
        let sheets = Sheets { dc, mode: HGLOBAL::default(), wide: None };
        let name = HSTRING::from(output.as_path());
        with_pages(crate::tests::sample().into(), |source| sheets.send(source, 0..source.count(), ("Mẫu", Some(&name)))).unwrap().unwrap();
        let _ = unsafe { DeleteDC(dc) };
        std::thread::sleep(std::time::Duration::from_secs(3));
        let pages = with_pages(std::fs::read(&output).unwrap().into(), |source| source.count()).unwrap();
        std::fs::remove_file(output).unwrap();
        assert_eq!(pages, 2);
    }
}
