#[derive(Default)]
pub(super) struct Board {
    system: Option<arboard::Clipboard>,
    own: String,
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
        !shared || self.system().is_some_and(|system| system.set_text(text).is_ok())
    }

    pub fn take(&mut self, shared: bool) -> Option<String> {
        if !shared {
            return Some(self.own.clone()).filter(|text| !text.is_empty());
        }
        self.system()?.get_text().ok().map(|text| text.replace("\r\n", "\n")).filter(|text| !text.is_empty())
    }
}
