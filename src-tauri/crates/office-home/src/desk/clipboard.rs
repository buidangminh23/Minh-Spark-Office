const LONGEST_HTML: usize = 32 << 20;

#[derive(Default)]
pub(crate) struct Board {
    system: Option<arboard::Clipboard>,
    own: String,
    own_html: Option<String>,
    own_picture: Option<Vec<u8>>,
}

fn png_of(picture: &arboard::ImageData) -> Result<Vec<u8>, png::EncodingError> {
    let side = |length: usize| u32::try_from(length).unwrap_or_default();
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, side(picture.width), side(picture.height));
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder.write_header()?.write_image_data(&picture.bytes)?;
    Ok(file)
}

impl Board {
    fn system(&mut self) -> Option<&mut arboard::Clipboard> {
        if self.system.is_none() {
            self.system = arboard::Clipboard::new().map_err(|error| eprintln!("clipboard: {error}")).ok();
        }
        self.system.as_mut()
    }

    pub fn put(&mut self, text: &str, shared: bool) -> bool {
        text.clone_into(&mut self.own);
        self.own_html = None;
        self.own_picture = None;
        !shared || self.system().is_some_and(|system| system.set_text(text).is_ok())
    }

    pub fn clear(&mut self, shared: bool) {
        self.own.clear();
        self.own_html = None;
        self.own_picture = None;
        if let Some(Err(error)) = shared.then(|| self.system().map(arboard::Clipboard::clear)).flatten() {
            eprintln!("clipboard: {error}");
        }
    }

    pub fn take_picture(&mut self, shared: bool) -> Result<Option<Vec<u8>>, String> {
        if !shared {
            return Ok(self.own_picture.clone());
        }
        let Some(system) = self.system() else { return Ok(None) };
        match system.get_image() {
            Ok(picture) => png_of(&picture).map(Some).map_err(|error| error.to_string()),
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    #[cfg(test)]
    pub fn put_picture(&mut self, picture: &[u8]) {
        self.own.clear();
        self.own_html = None;
        self.own_picture = Some(picture.to_vec());
    }

    pub fn put_styled(&mut self, text: &str, html: String, shared: bool) -> bool {
        text.clone_into(&mut self.own);
        if shared {
            return self.system().is_some_and(|system| system.set().html(html.as_str(), Some(text)).is_ok());
        }
        self.own_html = Some(html);
        true
    }

    pub fn take_html(&mut self, shared: bool) -> Option<String> {
        let html = if shared { self.system()?.get().html().ok() } else { self.own_html.clone() };
        html.filter(|html| !html.trim().is_empty() && html.len() <= LONGEST_HTML)
    }

    pub fn take(&mut self, shared: bool) -> Option<String> {
        if !shared {
            return Some(self.own.clone()).filter(|text| !text.is_empty());
        }
        self.system()?.get_text().ok().map(|text| text.replace("\r\n", "\n")).filter(|text| !text.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copied_picture_becomes_a_png() {
        let picture = arboard::ImageData { width: 2, height: 1, bytes: vec![255, 0, 0, 255, 0, 0, 255, 128].into() };
        let file = png_of(&picture).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(&file)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels).unwrap();
        assert_eq!(pixels, picture.bytes.as_ref());
        assert!(png_of(&arboard::ImageData { width: 2, height: 2, bytes: vec![0; 4].into() }).is_err());
    }
}
