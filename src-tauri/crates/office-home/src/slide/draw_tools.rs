use super::tools::{heading, tool, tool_row};
use super::Deck;
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{FormField, Popup, PopupRow};
use office_slide::{data_url, smart_rows, today, ChartKind, ChartTable, Element, ElementId, Media, SlideError, SmartKind, DATE_FORMATS, ICON_GROUPS, SYMBOLS};

const MOST_ROWS: usize = 6;
const MOST_ITEMS: usize = 8;
const MEDIA_LIMIT: usize = 60 * 1024 * 1024;
const BETWEEN: char = '|';
const FIRST_FORMULA: &str = "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}";
const VIDEOS: [(&str, &str); 4] = [("mp4", "video/mp4"), ("webm", "video/webm"), ("mov", "video/quicktime"), ("m4v", "video/mp4")];
const SOUNDS: [(&str, &str); 5] = [("mp3", "audio/mpeg"), ("wav", "audio/wav"), ("ogg", "audio/ogg"), ("m4a", "audio/mp4"), ("aac", "audio/aac")];
const NUMBER: &[Line] = &[tool("Số trang chiếu", "number")];

pub(super) fn kind_of(element: &Element) -> String {
    element.fields.text("type").unwrap_or_default()
}

pub(super) fn values(fields: &[FormField]) -> Vec<String> {
    fields.iter().map(|field| field.value.trim().to_owned()).collect()
}

fn ending(name: &str) -> String {
    name.rsplit('.').next().unwrap_or_default().to_lowercase()
}

impl App {
    pub(super) fn drawing_tool(&self, name: &str, given: &str) -> bool {
        match name {
            "chart" => ChartKind::read(Some(given)).into_iter().for_each(|kind| self.add_part(|deck| deck.document.add_chart(deck.view.slide(), kind))),
            "chart-kind" => ChartKind::read(Some(given)).into_iter().for_each(|kind| self.on_picked(|deck, slide, ids| deck.document.set_chart_kind(slide, ids, kind))),
            "chart-data" | "smart-items" | "formula" => self.edit_drawing(name),
            "smart" => SmartKind::read(given).into_iter().for_each(|kind| self.add_part(|deck| deck.document.add_smart_art(deck.view.slide(), kind))),
            "smart-kind" => SmartKind::read(given).into_iter().for_each(|kind| self.on_picked(|deck, slide, ids| deck.document.set_smart_kind(slide, ids, kind))),
            "icon" => self.add_part(|deck| deck.document.add_icon(deck.view.slide(), given)),
            "symbol" => self.put_symbol(given),
            "number" => self.put_field(|deck, slide, ids| deck.document.put_slide_number(slide, ids)),
            "date" => self.put_field(|deck, slide, ids| deck.document.put_date(slide, ids, given)),
            "model" => self.add_part(|deck| deck.document.add_model(deck.view.slide())),
            "video" => self.pick_media(Media::Video, &VIDEOS, "Video lớn hơn 60 MB. Hãy cắt ngắn hoặc nén video trước khi chèn."),
            "audio" => self.pick_media(Media::Audio, &SOUNDS, "Tệp âm thanh lớn hơn 60 MB."),
            _ => return false,
        }
        true
    }

    pub(super) fn drawing_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let charts = |name: &str| ChartKind::ALL.iter().map(|(_, id, label)| tool_row(&self.text.t(label), &format!("{name}:{id}"), false)).collect();
        let smart = |name: &str| SmartKind::ALL.iter().map(|(_, id, label)| tool_row(&self.text.t(label), &format!("{name}:{id}"), false)).collect();
        match popup {
            Popup::SlideCharts => charts("chart"),
            Popup::SlideChartKind => charts("chart-kind"),
            Popup::SlideSmartArt => smart("smart"),
            Popup::SlideSmartKind => smart("smart-kind"),
            Popup::SlideIcons => ICON_GROUPS.iter().flat_map(|group| std::iter::once(heading(self.text.t(group.label))).chain(group.icons.iter().map(|icon| tool_row(&self.text.t(icon.label), &format!("icon:{}", icon.id), false)))).collect(),
            Popup::SlideSymbols => {
                let signs = |signs: &str| signs.chars().map(|sign| tool_row(&sign.to_string(), &format!("symbol:{sign}"), false)).collect::<Vec<_>>();
                SYMBOLS.iter().flat_map(|(group, shown)| std::iter::once(heading(self.text.t(group))).chain(signs(shown))).collect()
            }
            Popup::SlideFields => self.lines(NUMBER).into_iter().chain(DATE_FORMATS.iter().map(|format| tool_row(&today(format), &format!("date:{format}"), false))).collect(),
            _ => Vec::new(),
        }
    }

    fn put_field(&self, put: impl FnOnce(&mut Deck, usize, &[ElementId]) -> Result<Option<ElementId>, SlideError>) {
        self.end_text();
        self.change_deck(|deck, _| {
            let (slide, ids) = (deck.view.slide(), deck.picked_ids());
            if let Some(id) = put(deck, slide, &ids)? {
                deck.view.select(vec![id]);
            }
            Ok(())
        });
    }

    fn put_symbol(&self, symbol: &str) {
        let (editing, writable) = self.with_deck(|deck| (deck.view.is_editing(), deck.picked().first().filter(|element| element.holds_text()).map(|element| element.id.clone()))).unwrap_or_default();
        if !editing && writable.is_none() {
            return self.add_part(|deck| deck.document.add_symbol(deck.view.slide(), symbol));
        }
        self.change_deck(|deck, fonts| {
            if let (false, Some(id)) = (editing, &writable) {
                deck.view.begin_text(&mut deck.document, fonts, id)?;
                deck.view.move_caret(&mut deck.document, fonts, office_slide::Motion::TextEnd, false)?;
            }
            deck.view.type_text(&mut deck.document, fonts, symbol)
        });
    }

    fn pick_media(&self, media: Media, kinds: &'static [(&'static str, &'static str)], too_large: &'static str) {
        let endings: Vec<&str> = kinds.iter().map(|(ending, _)| *ending).collect();
        self.pick_then(if media == Media::Video { "Video" } else { "Âm thanh" }, &endings, false, move |app, files| {
            for (name, bytes) in files {
                app.add_media(media, kinds, (&name, &bytes, too_large));
            }
        });
    }

    pub(super) fn add_media(&self, media: Media, kinds: &[(&str, &str)], (name, bytes, too_large): (&str, &[u8], &str)) {
        if bytes.len() > MEDIA_LIMIT {
            return self.fail(too_large);
        }
        let known = ending(name);
        let Some((_, mime)) = kinds.iter().find(|(ending, _)| *ending == known) else { return self.fail(&self.text.fill("Không đọc được \"{0}\".", &[name])) };
        let url = data_url(mime, bytes);
        self.add_part(|deck| deck.document.add_media(deck.view.slide(), media, (name, &url)));
    }

    pub(super) fn edit_picked_drawing(&self) -> bool {
        let picked = self.with_deck(|deck| deck.picked().first().map(|element| (deck.view.slide(), element.clone()))).flatten();
        let Some((slide, element)) = picked else { return false };
        let name = match kind_of(&element).as_str() {
            "chart" => "chart-data",
            "smartart" => "smart-items",
            "math" => "formula",
            _ => return self.edit_card(slide, &element),
        };
        self.edit_drawing(name);
        true
    }

    fn edit_drawing(&self, name: &str) {
        let picked = self.with_deck(|deck| deck.picked().first().map(|element| (deck.view.slide(), element.clone()))).flatten();
        match (name, picked) {
            ("chart-data", Some((slide, element))) if kind_of(&element) == "chart" => self.ask_chart(slide, &element),
            ("smart-items", Some((slide, element))) if kind_of(&element) == "smartart" => self.ask_items(slide, &element),
            ("formula", Some((slide, element))) if kind_of(&element) == "math" => self.ask_formula(Some((slide, element.id.clone()))),
            ("formula", _) => self.ask_formula(None),
            _ => self.tell("Chọn một đối tượng trên trang chiếu trước."),
        }
    }

    fn ask_chart(&self, slide: usize, element: &Element) {
        let Some(table) = ChartTable::of(element) else { return };
        let id = element.id.clone();
        let rows = table.series.len().min(MOST_ROWS);
        let series = (0..=rows).filter(|index| *index < MOST_ROWS).map(|index| text_field(&self.text.fill("Chuỗi {0} (tên: số; số; …)", &[&(index + 1).to_string()]), table.series.get(index).map_or("", String::as_str)));
        self.ask_form(Form {
            title: "Dữ liệu biểu đồ".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: [text_field("Tiêu đề", &table.title), text_field("Danh mục (cách nhau bằng dấu ;)", &table.categories)].into_iter().chain(series).collect(),
            submit: Box::new(move |app, fields| {
                let mut values = values(fields);
                let series = values.split_off(2).into_iter().chain(table.series.iter().skip(MOST_ROWS).cloned()).collect();
                let wanted = ChartTable { title: values[0].clone(), categories: values[1].clone(), series };
                if !wanted.is_valid() {
                    return Err(app.text.t("Mỗi chuỗi cần một tên, dấu hai chấm rồi các số cách nhau bằng dấu chấm phẩy, ví dụ Thực tế: 35; 52,5; 75."));
                }
                let id = id.clone();
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_chart_table(slide, &id, &wanted))))
            }),
        });
    }

    fn ask_items(&self, slide: usize, element: &Element) {
        let (rows, id) = (smart_rows(element), element.id.clone());
        let shown = (rows.len() + 1).min(MOST_ITEMS);
        let line = |index: usize| rows.get(index).map(|(title, detail)| if detail.is_empty() { title.clone() } else { format!("{title} {BETWEEN} {detail}") }).unwrap_or_default();
        self.ask_form(Form {
            title: "Nội dung SmartArt".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: (0..shown).map(|index| text_field(&self.text.fill("Mục {0} (tiêu đề | mô tả)", &[&(index + 1).to_string()]), &line(index))).collect(),
            submit: Box::new(move |_, fields| {
                let read = |line: String| line.split_once(BETWEEN).map_or((line.clone(), String::new()), |(title, detail)| (title.trim().to_owned(), detail.trim().to_owned()));
                let wanted: Vec<_> = values(fields).into_iter().map(read).chain(rows.iter().skip(MOST_ITEMS).cloned()).collect();
                let id = id.clone();
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_smart_rows(slide, &id, &wanted))))
            }),
        });
    }

    fn ask_formula(&self, target: Option<(usize, ElementId)>) {
        let now = target.as_ref().and_then(|(slide, id)| self.with_deck(|deck| deck.document.formula(*slide, id)).flatten());
        self.ask_form(Form {
            title: "Công thức Toán (LaTeX)".into(),
            text: String::new(),
            agree: if target.is_some() { "Áp dụng" } else { "Chèn" },
            fields: vec![text_field("", now.as_deref().unwrap_or(FIRST_FORMULA))],
            submit: Box::new(move |app, fields| {
                let latex = fields.first().map(|field| field.value.trim().to_owned()).unwrap_or_default();
                if latex.is_empty() {
                    return Err(app.text.t("Nhập công thức trước."));
                }
                let target = target.clone();
                Ok(Box::new(move |app| match target {
                    Some((slide, id)) => app.change_deck(|deck, _| deck.document.set_formula(slide, &id, &latex)),
                    None => app.add_part(|deck| deck.document.add_formula(deck.view.slide(), &latex)),
                }))
            }),
        });
    }
}
