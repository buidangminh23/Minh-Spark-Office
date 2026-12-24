const LONGEST_HTML: usize = 32 << 20;

#[derive(Default)]
pub(crate) struct Board {
    system: Option<arboard::Clipboard>,
    own: String,
    own_html: Option<String>,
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
        !shared || self.system().is_some_and(|system| system.set_text(text).is_ok())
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
