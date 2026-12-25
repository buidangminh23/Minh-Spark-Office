use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use office_paint::Bitmap;
use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg::{fontdb, ImageHrefResolver, Options, Tree};
use std::sync::{Arc, OnceLock};
use std::thread;

pub const PREFIX: &str = "data:image/svg+xml";
const LONGEST: usize = 8 * 1024 * 1024;
const LARGEST_SIDE: u32 = 4096;
const STACK: usize = 32 * 1024 * 1024;
const USUAL_FONT: &str = "Arial";

fn plain(text: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        if byte != b'%' {
            bytes.push(byte);
            continue;
        }
        let mut digit = || char::from(rest.next()?).to_digit(16);
        bytes.push((digit()? * 16 + digit()?) as u8);
    }
    Some(bytes)
}

fn markup(source: &str) -> Option<String> {
    let (head, data) = source.split_once(',').filter(|_| source.len() <= LONGEST)?;
    let bytes = if head.ends_with(";base64") { STANDARD.decode(data).ok()? } else { plain(data)? };
    String::from_utf8(bytes).ok()
}

fn fonts(markup: &str) -> Arc<fontdb::Database> {
    static FONTS: OnceLock<Arc<fontdb::Database>> = OnceLock::new();
    if !markup.contains("<text") {
        return Arc::default();
    }
    FONTS.get_or_init(|| {
        let mut fonts = fontdb::Database::new();
        fonts.load_system_fonts();
        fonts.set_sans_serif_family(USUAL_FONT);
        Arc::new(fonts)
    }).clone()
}

fn with_tree<R: Send + 'static>(source: &str, work: impl FnOnce(&Tree) -> Option<R> + Send + 'static) -> Option<R> {
    let markup = markup(source)?;
    let read = move || {
        let closed = ImageHrefResolver { resolve_data: Box::new(|_, _, _| None), resolve_string: Box::new(|_, _| None) };
        let options = Options { image_href_resolver: closed, fontdb: fonts(&markup), font_family: USUAL_FONT.to_owned(), ..Options::default() };
        work(&Tree::from_str(&markup, &options).ok()?)
    };
    thread::Builder::new().stack_size(STACK).spawn(read).ok()?.join().ok()?
}

pub fn size(source: &str) -> Option<(f32, f32)> {
    with_tree(source, |tree| Some((tree.size().width(), tree.size().height())))
}

pub fn draws(source: &str) -> bool {
    size(source).is_some()
}

pub fn draw(source: &str, (width, height): (u32, u32)) -> Option<Bitmap> {
    with_tree(source, move |tree| {
        let (width, height) = (width.clamp(1, LARGEST_SIDE), height.clamp(1, LARGEST_SIDE));
        let mut sheet = Pixmap::new(width, height)?;
        let fitted = Transform::from_scale(width as f32 / tree.size().width(), height as f32 / tree.size().height());
        resvg::render(tree, fitted, &mut sheet.as_mut());
        Bitmap::from_premultiplied(width, height, sheet.take())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drawings_are_read_and_outside_files_are_not() {
        let shape = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2240%22%20height%3D%2220%22%3E%3Crect%20width%3D%2220%22%20height%3D%2220%22%20fill%3D%22%23ff0000%22%2F%3E%3Cimage%20href%3D%22C%3A%5Cx.png%22%20width%3D%2240%22%20height%3D%2220%22%2F%3E%3C%2Fsvg%3E";
        assert_eq!(size(shape), Some((40.0, 20.0)));
        let drawn = draw(shape, (80, 40)).unwrap();
        assert_eq!((&drawn.pixels()[..4], &drawn.pixels()[79 * 4..80 * 4]), (&[255, 0, 0, 255][..], &[0; 4][..]));
    }

    #[test]
    fn damaged_drawings_are_refused() {
        let deep = format!("{PREFIX},{}", "<g>".repeat(100_000));
        for source in [&deep, "data:image/svg+xml,%", "data:image/svg+xml,%zz", "data:image/svg+xml;base64,@@", "data:image/svg+xml,<svg>", "data:image/svg+xml"] {
            assert_eq!(size(source), None);
        }
    }
}
