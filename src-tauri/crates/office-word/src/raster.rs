const PNG_HEAD: [u8; 4] = [0x89, 0x50, 0x4e, 0x47];
const JPEG_HEAD: [u8; 2] = [0xff, 0xd8];

fn big(bytes: &[u8], at: usize) -> Option<f64> {
    Some(f64::from(u16::from_be_bytes([*bytes.get(at)?, *bytes.get(at + 1)?])))
}

fn wide(bytes: &[u8], at: usize) -> Option<f64> {
    Some(f64::from(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?)))
}

fn small(bytes: &[u8], at: usize) -> Option<f64> {
    Some(f64::from(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?])))
}

fn jpeg(bytes: &[u8]) -> Option<(f64, f64)> {
    let mut at = 2;
    while at + 9 < bytes.len() {
        if bytes[at] != 0xff {
            at += 1;
            continue;
        }
        let marker = bytes[at + 1];
        if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
            return Some((big(bytes, at + 7)?, big(bytes, at + 5)?));
        }
        at += 2 + big(bytes, at + 2)? as usize;
    }
    None
}

pub fn size(bytes: &[u8]) -> Option<(f64, f64)> {
    if bytes.starts_with(&PNG_HEAD) {
        return Some((wide(bytes, 16)?, wide(bytes, 20)?));
    }
    if bytes.starts_with(b"GIF") {
        return Some((small(bytes, 6)?, small(bytes, 8)?));
    }
    if bytes.starts_with(b"BM") {
        return Some((small(bytes, 18)?, small(bytes, 22)?));
    }
    bytes.starts_with(&JPEG_HEAD).then(|| jpeg(bytes)).flatten()
}
