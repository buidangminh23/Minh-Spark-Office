use crate::app::App;
use crate::Act;
use slint::platform::Key;
use slint::SharedString;

const LINE: f32 = 48.0;
const PAGE_SHARE: f32 = 0.9;

fn act_of(text: &str, control: bool, alt: bool) -> Option<Act> {
    let is = |key: Key| text == SharedString::from(key).as_str();
    match (control, alt) {
        (true, false) => match text {
            "=" | "+" => Some(Act::ZoomIn),
            "-" | "_" => Some(Act::ZoomOut),
            "0" => Some(Act::FitWidth),
            "p" | "P" => Some(Act::Full),
            _ if is(Key::Home) => Some(Act::FirstPage),
            _ if is(Key::End) => Some(Act::LastPage),
            _ => None,
        },
        (false, _) if is(Key::Home) => Some(Act::FirstPage),
        (false, _) if is(Key::End) => Some(Act::LastPage),
        _ => None,
    }
}

fn step_of(text: &str, shift: bool, height: f32) -> Option<(f32, f32)> {
    let page = height * PAGE_SHARE;
    let steps = [(Key::UpArrow, (0.0, LINE)), (Key::DownArrow, (0.0, -LINE)), (Key::LeftArrow, (LINE, 0.0)), (Key::RightArrow, (-LINE, 0.0)), (Key::PageUp, (0.0, page)), (Key::PageDown, (0.0, -page))];
    if text == " " {
        return Some((0.0, if shift { page } else { -page }));
    }
    steps.into_iter().find_map(|(key, step)| (text == SharedString::from(key).as_str()).then_some(step))
}

impl App {
    pub(super) fn reader_key(&self, text: &str, control: bool, shift: bool, alt: bool) -> bool {
        if let Some(act) = act_of(text, control, alt) {
            let value = if act == Act::Full { self.text.t("In") } else { String::new() };
            self.act(act, &value);
            return true;
        }
        if control || alt {
            return false;
        }
        let Some((across, down)) = step_of(text, shift, self.reader.size.get().1) else { return false };
        self.scroll_reader(across, down, false);
        true
    }
}
