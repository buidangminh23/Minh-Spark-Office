use super::book::Column;
use crate::js;
use crate::percent;
use base64::prelude::{Engine, BASE64_STANDARD};

const KINDS: [(&str, &str); 20] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("svg", "image/svg+xml"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
    ("tiff", "image/tiff"),
    ("mp4", "video/mp4"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
    ("m4v", "video/x-m4v"),
    ("mpg", "video/mpeg"),
    ("ogv", "video/ogg"),
    ("avi", "video/x-msvideo"),
    ("wmv", "video/x-ms-wmv"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("m4a", "audio/mp4"),
    ("ogg", "audio/ogg"),
];
const SAME: [(&str, &str); 7] = [
    ("image/jpg", "jpg"),
    ("audio/mp3", "mp3"),
    ("audio/x-wav", "wav"),
    ("audio/wave", "wav"),
    ("audio/x-m4a", "m4a"),
    ("audio/aac", "m4a"),
    ("audio/webm", "webm"),
];

pub const PIXEL: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 122, 94, 171, 63, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

pub struct Data {
    pub family: String,
    pub extension: &'static str,
    pub bytes: Vec<u8>,
}

pub struct Part {
    pub path: String,
    pub data: Vec<u8>,
}

#[derive(Default)]
pub struct Files {
    pub books: Vec<(String, Vec<Column>)>,
    pub parts: Vec<Part>,
    media: usize,
}

pub fn kind_of(extension: &str) -> Option<&'static str> {
    KINDS.iter().find(|(name, _)| *name == extension).map(|(_, kind)| *kind)
}

fn extension_of(kind: &str) -> Option<&'static str> {
    let known = KINDS.iter().find(|(_, mime)| *mime == kind).map(|(name, _)| *name);
    known.or_else(|| SAME.iter().find(|(mime, _)| *mime == kind).map(|(_, name)| *name))
}

pub fn decode(url: &str) -> Option<Data> {
    let (head, body) = url.strip_prefix("data:")?.split_once(',')?;
    let mut settings = head.split(';');
    let kind = settings.next()?.trim().to_ascii_lowercase();
    let bytes = if settings.any(|setting| setting.trim().eq_ignore_ascii_case("base64")) {
        BASE64_STANDARD.decode(body.trim()).ok()?
    } else {
        percent::decode(body).into_bytes()
    };
    let extension = extension_of(&kind)?;
    Some(Data { family: kind.split('/').next()?.to_owned(), extension, bytes }).filter(|data| !data.bytes.is_empty())
}

impl Files {
    pub fn media(&mut self, extension: &str, data: Vec<u8>) -> String {
        let name = |path: &str| path.strip_prefix("ppt/").map(|path| format!("../{path}")).unwrap_or_default();
        let same = |part: &&Part| part.path.starts_with("ppt/media/") && part.data == data;
        if let Some(known) = self.parts.iter().find(same) {
            return name(&known.path);
        }
        self.media += 1;
        let path = format!("ppt/media/media{}.{extension}", self.media);
        let target = name(&path);
        self.parts.push(Part { path, data });
        target
    }

    pub fn add(&mut self, path: String, data: impl Into<Vec<u8>>) {
        self.parts.push(Part { path, data: data.into() });
    }

    pub fn count(&self, folder: &str) -> usize {
        self.parts.iter().filter(|part| part.path.starts_with(folder)).count()
    }
}

fn big(bytes: &[u8], at: usize, count: usize) -> Option<f64> {
    bytes.get(at..at + count).map(|bytes| bytes.iter().fold(0.0, |sum, byte| sum * 256.0 + f64::from(*byte)))
}

fn jpeg_size(bytes: &[u8]) -> Option<[f64; 2]> {
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let code = *bytes.get(at + 1)?;
        if (0xc0..=0xcf).contains(&code) && ![0xc4, 0xc8, 0xcc].contains(&code) {
            return Some([big(bytes, at + 7, 2)?, big(bytes, at + 5, 2)?]);
        }
        at += if code == 0xff { 1 } else { 2 + big(bytes, at + 2, 2)?.max(2.0) as usize };
    }
}

pub fn size(bytes: &[u8]) -> Option<[f64; 2]> {
    let size = match bytes {
        [0x89, b'P', b'N', b'G', ..] => [big(bytes, 16, 4)?, big(bytes, 20, 4)?],
        [b'G', b'I', b'F', ..] => [f64::from(bytes.get(6..8).map(|side| u16::from_le_bytes([side[0], side[1]]))?), f64::from(bytes.get(8..10).map(|side| u16::from_le_bytes([side[0], side[1]]))?)],
        [0xff, 0xd8, ..] => jpeg_size(bytes)?,
        _ => return None,
    };
    size.iter().all(|side| *side > 0.0).then_some(size)
}

pub fn fit(size: [f64; 2], limit: [f64; 2]) -> [f64; 2] {
    let scale = (limit[0] / size[0]).min(limit[1] / size[1]);
    size.map(|side| js::round_to(side * scale, 1000.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_data_urls_and_sizes() {
        assert_eq!(size(PIXEL), Some([1.0, 1.0]));
        assert_eq!(size(b"\xff\xd8\xff\xc0\x00\x11\x08\x00\x20\x00\x40\x03"), Some([64.0, 32.0]));
        assert_eq!(size(b"\xff\xd8\xff"), None);
        let data = decode("data:image/svg+xml;charset=utf-8,%3Csvg/%3E").expect("svg");
        assert_eq!((data.extension, data.bytes.as_slice(), data.family.as_str()), ("svg", b"<svg/>".as_slice(), "image"));
        assert!(decode("data:text/html,x").is_none() && decode("https://example.com/a.png").is_none());
    }

    #[test]
    fn the_same_picture_is_stored_once() {
        let mut files = Files::default();
        assert_eq!(files.media("png", vec![1]), files.media("png", vec![1]));
        assert_eq!(files.media("png", vec![2]), "../media/media2.png");
    }
}
