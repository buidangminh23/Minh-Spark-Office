use super::menus::short;
use super::tools::{tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{Popup, PopupRow};
use office_slide::{Brush, Caps, Direction, TextCase, TextChange, WORD_ARTS};

const SPACINGS: [(&str, &str); 5] = [("Rất sát", "-3"), ("Sát", "-1.5"), ("Bình thường", "0"), ("Thưa", "3"), ("Rất thưa", "6")];
const COLUMNS: [(&str, &str); 3] = [("Một cột", "1"), ("Hai cột", "2"), ("Ba cột", "3")];
const DIRECTIONS: [(&str, &str); 4] = [("Ngang", "horizontal"), ("Xoay 90°", "rotate-90"), ("Xoay 270°", "rotate-270"), ("Xếp chồng", "stacked")];
const CAPS: &[Line] = &[Line::Rule, tool("Chữ hoa nhỏ", "caps:small"), tool("Toàn chữ hoa", "caps:all"), tool("Bỏ kiểu chữ hoa", "caps:none")];
const PARAGRAPH_LIMITS: [(f64, f64); 4] = [(0.0, 8.0), (0.0, 80.0), (0.8, 4.0), (1.0, 4.0)];

fn word_change(name: &str, given: &str) -> Option<TextChange> {
    Some(match name {
        "spacing" => TextChange::Spacing(given.parse().ok()?),
        "columns" => TextChange::Columns(given.parse().ok()?),
        "direction" => TextChange::Direction(match given {
            "rotate-90" => Some(Direction::Right),
            "rotate-270" => Some(Direction::Left),
            "stacked" => Some(Direction::Stacked),
            _ => None,
        }),
        "caps" => TextChange::Caps(match given {
            "small" => Caps::Small,
            "all" => Caps::All,
            _ => Caps::None,
        }),
        "case" => TextChange::Case(TextCase::ALL.get(given.parse::<usize>().ok()?)?.0),
        _ => return None,
    })
}

impl App {
    pub(super) fn word_tool(&self, name: &str, given: &str) -> bool {
        match (name, word_change(name, given)) {
            (_, Some(change)) => self.change_words(&change),
            ("paragraph", _) => self.ask_paragraph(),
            ("word-art", _) => self.add_part(|deck| deck.document.add_word_art(deck.view.slide(), given.parse().unwrap_or_default())),
            _ => return false,
        }
        true
    }

    pub(super) fn add_part(&self, add: impl FnOnce(&mut super::Deck) -> Result<office_slide::ElementId, office_slide::SlideError>) {
        self.change_deck(|deck, _| {
            let id = add(deck)?;
            deck.view.select(vec![id]);
            Ok(())
        });
    }

    fn set_of(&self, name: &str, rows: &[(&str, &str)], now: &str) -> Vec<PopupRow> {
        rows.iter().map(|(label, value)| tool_row(&self.text.t(label), &format!("{name}:{value}"), *value == now)).collect()
    }

    pub(super) fn word_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let number = |key: &'static str, fallback: f64| short(self.picked_number(|element| element.fields.number(key)).unwrap_or(fallback));
        let direction = || self.with_deck(|deck| deck.picked().first().and_then(|element| element.fields.text("textDirection"))).flatten().unwrap_or_else(|| "horizontal".to_owned());
        match popup {
            Popup::SlideSpacing => self.set_of("spacing", &SPACINGS, &number("letterSpacing", 0.0)),
            Popup::SlideColumns => self.set_of("columns", &COLUMNS, &number("textColumns", 1.0)),
            Popup::SlideDirection => self.set_of("direction", &DIRECTIONS, &direction()),
            Popup::SlideCase => {
                let cases = TextCase::ALL.iter().enumerate().map(|(index, (_, label))| tool_row(&self.text.t(label), &format!("case:{index}"), false));
                cases.chain(self.lines(CAPS)).collect()
            }
            Popup::SlideWordArt => WORD_ARTS.iter().enumerate().map(|(index, art)| tool_row(&self.text.t(art.label), &format!("word-art:{index}"), false)).collect(),
            _ => Vec::new(),
        }
    }

    pub(super) fn take_brush(&self) {
        let had = self.slides_screen.brush.take().is_some();
        let brush = self.with_deck(|deck| deck.picked().first().map(|element| Brush::of(element))).flatten();
        if !had && brush.is_none() {
            return self.tell("Chọn một đối tượng trên trang chiếu trước.");
        }
        self.slides_screen.brush.replace(brush.filter(|_| !had));
        self.show_deck();
    }

    pub(super) fn apply_brush(&self) {
        let picked = self.with_deck(|deck| !deck.view.selection().is_empty()).unwrap_or_default();
        if !picked {
            return;
        }
        if let Some(brush) = self.slides_screen.brush.take() {
            self.on_picked(|deck, slide, ids| deck.document.paint_format(slide, ids, &brush));
        }
    }

    fn ask_paragraph(&self) {
        let picked = self.with_deck(|deck| deck.picked().into_iter().find(|element| element.holds_text())).flatten();
        let Some(element) = picked else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        let number = |key: &str, fallback: f64| short(element.fields.number(key).unwrap_or(fallback));
        self.ask_form(Form {
            title: "Đoạn văn".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                text_field("Mức thụt lề (0-8)", &element.indent().to_string()),
                text_field("Lề trong (px)", &number("padding", 0.0)),
                text_field("Giãn dòng", &number("lineHeight", 1.4)),
                text_field("Số cột", &number("textColumns", 1.0)),
            ],
            submit: Box::new(|app, fields| {
                let values: Vec<f64> = fields.iter().filter_map(|field| super::forms::typed(&field.value)).collect();
                if values.len() != fields.len() || values.iter().zip(PARAGRAPH_LIMITS).any(|(value, (least, most))| *value < least || *value > most) {
                    return Err(app.text.t("Nhập số vào mọi ô: thụt lề 0-8, lề trong 0-80, giãn dòng 0,8-4, số cột 1-4."));
                }
                Ok(Box::new(move |app| {
                    app.on_picked(|deck, slide, ids| {
                        let changes = [TextChange::Indent(values[0] as u32), TextChange::Padding(values[1]), TextChange::LineHeight(values[2]), TextChange::Columns(values[3] as u32)];
                        deck.document.format_all(slide, ids, &changes)
                    });
                }))
            }),
        });
    }
}
