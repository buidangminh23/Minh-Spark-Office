use crate::fields::Fields;
use crate::markers::roman;
use crate::sheet::Sheet;
use crate::view::View;
use chrono::Local;
use office_paint::{Alignment, Color, Fonts, Surface, TextOptions, TextStyle};

const SIZE: f32 = 12.0;
const LINE: f32 = 16.0;
const LEAST_OFFSET: f32 = 12.0;
const LIFT: f32 = 10.0;
const ZONE_GAP: f32 = 12.0;
const INK: Color = Color::rgb(0x6b, 0x72, 0x80);
const DEFAULT_PLACE: &str = "bottom-right";
const PAGE_TOKEN: &str = "{page}";
const ROMAN_TOKEN: &str = "{roman}";
const DEFAULT_FORMAT: &str = "page-of";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarginOf {
    First,
    Even,
    Every,
}

impl MarginOf {
    fn page(page: &Fields, sheet: &Sheet, index: usize) -> Self {
        if index == 0 && page.flag("differentFirstPage") {
            Self::First
        } else if page.flag("differentOddEven") && (sheet.first_number + index).is_multiple_of(2) {
            Self::Even
        } else {
            Self::Every
        }
    }

    pub fn keys(self) -> [&'static str; 2] {
        match self {
            Self::First => ["headerFirst", "footerFirst"],
            Self::Even => ["headerEven", "footerEven"],
            Self::Every => ["header", "footer"],
        }
    }
}

impl View {
    pub fn margin_at(&self, x: f32, y: f32) -> Option<MarginOf> {
        if self.mode.is_endless() {
            return None;
        }
        let (x, y) = self.off_screen(x, y);
        let index = self.page_at(x, y);
        let (across, down) = ((x - self.page_left(index)) as f32, (y - self.page_top(index)) as f32);
        let sheet = &self.sheet;
        let in_margin = (0.0..sheet.top).contains(&down) || (sheet.height - sheet.bottom..sheet.height).contains(&down);
        if !in_margin || !(0.0..sheet.width).contains(&across) {
            return None;
        }
        Some(MarginOf::page(self.page_fields()?, sheet, index))
    }
}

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
        self.sheet.first_number + index
    }

    fn total(&self) -> usize {
        self.number(self.pages - 1)
    }

    fn source(&self, margin: MarginOf, header: bool) -> String {
        let [top, bottom] = margin.keys();
        let text = self.page.text(if header { top } else { bottom }).unwrap_or_default();
        let title = self.title.rsplit_once('.').map_or(self.title, |parts| parts.0);
        text.replace("{title}", title).replace("{date}", &Local::now().format("%-d/%-m/%Y").to_string())
    }

    fn number_pattern(&self) -> String {
        match self.page.text("pageNumberFormat").as_deref().unwrap_or(DEFAULT_FORMAT) {
            "plain" => PAGE_TOKEN.to_owned(),
            "page" => format!("Trang {PAGE_TOKEN}"),
            "dash" => format!("\u{2013} {PAGE_TOKEN} \u{2013}"),
            "roman" => ROMAN_TOKEN.to_owned(),
            _ => format!("Trang {PAGE_TOKEN} / {{pages}}"),
        }
    }

    fn page_number(&self, margin: MarginOf, header: bool) -> Option<(usize, String)> {
        if margin == MarginOf::First || !self.page.flag("pageNumbers") {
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
        Some((zone, self.number_pattern()))
    }

    pub(crate) fn has_roman_numbers(&self) -> bool {
        self.page.flag("pageNumbers") && self.number_pattern() == ROMAN_TOKEN
    }

    pub(crate) fn patterns(&self, margin: MarginOf, header: bool) -> [String; 3] {
        let mut texts = zones(&self.source(margin, header));
        if let Some((zone, number)) = self.page_number(margin, header) {
            let text = &mut texts[zone];
            *text = if text.is_empty() { number } else { format!("{text}  {number}") };
        }
        texts
    }

    pub fn texts(&self, index: usize, header: bool) -> [String; 3] {
        let number = self.number(index);
        let (page, roman, total) = (number.to_string(), roman(number).to_uppercase(), self.total().to_string());
        self.patterns(MarginOf::page(self.page, self.sheet, index), header).map(|text| text.replace(PAGE_TOKEN, &page).replace("{pages}", &total).replace(ROMAN_TOKEN, &roman))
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
                fonts.draw(surface, &block, x + sheet.left_of(index) + zone as f32 * (width + ZONE_GAP), y + offset);
            }
        }
    }
}
