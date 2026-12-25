use super::show_lens::{lens_picture, spot_picture};
use super::show_marks::{LASER, MAGNIFIER, NO_TOOL, PEN, SPOTLIGHT};
use crate::app::App;
use slint::{ComponentHandle, Image};

const PAD: [&str; 4] = ["applause", "ding", "drum", "fanfare"];

impl App {
    pub(super) fn use_show_tool(&self, tool: i32) {
        let slides = self.slides();
        let tool = if slides.get_show_tool() == tool { NO_TOOL } else { tool };
        slides.set_show_tool(tool);
        if tool == SPOTLIGHT {
            slides.set_spot_mask(spot_picture(self.home.window().scale_factor()));
        }
        self.show_lens();
    }

    pub(super) fn show_extra(&self, value: &str) -> bool {
        let slides = self.slides();
        match value.split_once(':').unwrap_or((value, "")) {
            ("pen", _) => self.use_show_tool(PEN),
            ("laser", _) => self.use_show_tool(LASER),
            ("spotlight", _) => self.use_show_tool(SPOTLIGHT),
            ("magnifier", _) => self.use_show_tool(MAGNIFIER),
            ("pad", _) => slides.set_show_pad(!slides.get_show_pad()),
            ("prompter", _) => slides.set_show_prompter(!slides.get_show_prompter()),
            ("sound", key) => return self.play_pad(key),
            _ => return false,
        }
        true
    }

    pub(super) fn play_pad(&self, key: &str) -> bool {
        let Some(sound) = key.parse::<usize>().ok().and_then(|number| PAD.get(number.checked_sub(1)?)) else { return false };
        self.slides_screen.speaker.play(sound, false);
        true
    }

    pub(super) fn point_lens(&self, at: (f32, f32)) {
        self.slides_screen.lens_at.set(at);
        self.show_lens();
    }

    pub(super) fn show_lens(&self) {
        let slides = self.slides();
        if slides.get_show_tool() != MAGNIFIER {
            return;
        }
        let lens = lens_picture(&slides.get_picture(), self.show_size(), self.slides_screen.lens_at.get(), self.home.window().scale_factor());
        slides.set_lens(lens.unwrap_or_default());
    }

    pub(super) fn rest_extras(&self) {
        let slides = self.slides();
        slides.set_show_tool(NO_TOOL);
        slides.set_show_pad(false);
        slides.set_show_prompter(false);
        slides.set_lens(Image::default());
        slides.set_spot_mask(Image::default());
    }
}
