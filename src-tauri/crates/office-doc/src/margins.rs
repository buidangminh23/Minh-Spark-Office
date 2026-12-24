use crate::fields::Fields;
use crate::markers::roman;
use crate::sheet::Sheet;
use chrono::Local;
use office_paint::{Alignment, Color, Fonts, Surface, TextOptions, TextStyle};

const SIZE: f32 = 12.0;
const LINE: f32 = 16.0;
const LEAST_OFFSET: f32 = 12.0;
const LIFT: f32 = 10.0;
const ZONE_GAP: f32 = 12.0;
const INK: Color = Color::rgb(0x6b, 0x72, 0x80);
const DEFAULT_PLACE: &str = "bottom-right";
const DEFAULT_FORMAT: &str = "page-of";

pub struct PageLines<'a> {
    pub page: &'a Fields,
    pub sheet: &'a Sheet,
    pub title: &'a str,
    pub pages: usize,
}

fn zones(text: &str) -> [String; 3] {
    let mut parts = text.splitn(3, '\t').map(str::to_owned);
    std::array::from_fn(|_| parts.next().unwrap_or_default())
}

impl PageLines<'_> {
    fn number(&self, index: usize) -> usize {
        self.page.number("pageNumberStart").map_or(1, |start| start.max(0.0) as usize) + index
    }

    fn total(&self) -> usize {
        self.number(self.pages - 1)
    }

    fn source(&self, index: usize, header: bool) -> String {
        let first = index == 0 && self.page.flag("differentFirstPage");
        let even = self.page.flag("differentOddEven") && self.number(index).is_multiple_of(2);
        let key = match (header, first, even) {
            (true, true, _) => "headerFirst",
            (true, false, true) => "headerEven",
            (true, false, false) => "header",
            (false, true, _) => "footerFirst",
            (false, false, true) => "footerEven",
            (false, false, false) => "footer",
        };
        self.page.text(key).unwrap_or_default()
    }

    fn fill_in(&self, text: &str, index: usize) -> String {
        if !text.contains('{') {
            return text.to_owned();
        }
        let title = self.title.rsplit_once('.').map_or(self.title, |parts| parts.0);
        let date = Local::now().format("%-d/%-m/%Y").to_string();
        text.replace("{page}", &self.number(index).to_string()).replace("{pages}", &self.total().to_string()).replace("{title}", title).replace("{date}", &date)
    }

    fn page_number(&self, index: usize, header: bool) -> Option<(usize, String)> {
        let hidden = index == 0 && self.page.flag("differentFirstPage");
        if hidden || !self.page.flag("pageNumbers") {
            return None;
        }
        let place = self.page.text("pageNumberPosition").unwrap_or_else(|| DEFAULT_PLACE.to_owned());
        let (edge, side) = place.split_once('-')?;
        if (edge == "top") != header {
            return None;
        }
        let zone = match side {
            "left" => 0,
            "center" => 1,
            _ => 2,
        };
        let number = self.number(index);
        let text = match self.page.text("pageNumberFormat").as_deref().unwrap_or(DEFAULT_FORMAT) {
            "plain" => number.to_string(),
            "page" => format!("Trang {number}"),
            "dash" => format!("\u{2013} {number} \u{2013}"),
            "roman" => roman(number).to_uppercase(),
            _ => format!("Trang {number} / {}", self.total()),
        };
        Some((zone, text))
    }

    pub fn texts(&self, index: usize, header: bool) -> [String; 3] {
        let mut texts = zones(&self.fill_in(&self.source(index, header), index));
        if let Some((zone, number)) = self.page_number(index, header) {
            let text = &mut texts[zone];
            *text = if text.is_empty() { number } else { format!("{text}  {number}") };
        }
        texts
    }

    pub fn paint(&self, fonts: &mut Fonts, surface: &mut Surface, index: usize, (x, y): (f32, f32)) {
        let sheet = self.sheet;
        let width = (sheet.content_width() - 2.0 * ZONE_GAP) / 3.0;
        let top = LEAST_OFFSET.max(sheet.top / 2.0 - LIFT);
        let bottom = sheet.height - LEAST_OFFSET.max(sheet.bottom / 2.0 - LIFT) - LINE;
        let style = TextStyle { family: sheet.text.family.clone(), size: SIZE, color: INK, ..TextStyle::default() };
        for (header, offset) in [(true, top), (false, bottom)] {
            for (zone, text) in self.texts(index, header).iter().enumerate().filter(|(_, text)| !text.is_empty()) {
                let align = [Alignment::Left, Alignment::Center, Alignment::Right][zone];
                let options = TextOptions { width: Some(width), align, line_height: Some(LINE / SIZE) };
                let block = fonts.layout(text, &style, &[], options, surface.scale());
                fonts.draw(surface, &block, x + sheet.left + zone as f32 * (width + ZONE_GAP), y + offset);
            }
        }
    }
}
