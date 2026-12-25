use super::blocks::at;
use super::drawing::data_url;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{Do, Rule};
use super::page::{is_color, whole};
use crate::app::App;
use crate::desk::{choice_field, text_field, Form};
use crate::{Act, FormField, PopupRow};
use office_doc::{fold, Fields};
use slint::{Image, ModelRc, VecModel};

const ICONS: &str = include_str!("icons.tsv");
const MOST_SHOWN: usize = 45;
const INK: &str = "#2b579a";
const SHOWN_INK: &str = "#374151";
const USUAL_SIDE: &str = "64";
const LEAST_SIDE: f64 = 16.0;
const MOST_SIDE: f64 = 200.0;
const MOST_STROKE: f64 = 4.0;
const FILLS: [(&str, &str); 2] = [("Chỉ nét", ""), ("Nền nhạt", "1")];

#[derive(Clone, Copy)]
struct Icon {
    group: &'static str,
    name: &'static str,
    words: &'static str,
    drawing: &'static str,
}

fn icons() -> impl Iterator<Item = Icon> {
    ICONS.lines().filter_map(|line| {
        let mut parts = line.splitn(4, '\t');
        Some(Icon { group: parts.next()?, name: parts.next()?, words: parts.next()?, drawing: parts.next()? })
    })
}

fn groups() -> Vec<&'static str> {
    let mut names: Vec<&str> = icons().map(|icon| icon.group).collect();
    names.dedup();
    names
}

fn matching(words: &str) -> Vec<Icon> {
    let wanted = fold(words);
    let is_match = |icon: &Icon| {
        let known = format!("{} {} {}", fold(icon.name), icon.words, fold(icon.group));
        wanted.split_whitespace().all(|word| known.contains(word))
    };
    icons().filter(is_match).take(MOST_SHOWN).collect()
}

impl Icon {
    fn svg(&self, side: f64, ink: &str, stroke: f64, filled: bool) -> String {
        let fill = if filled { format!(r#"fill="{ink}" fill-opacity="0.22""#) } else { r#"fill="none""#.to_owned() };
        format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{side}" height="{side}" viewBox="0 0 24 24" {fill} stroke="{ink}" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{}</svg>"#, self.drawing)
    }

    fn shown(&self) -> Image {
        Image::load_from_svg_data(self.svg(24.0, SHOWN_INK, 2.0, false).as_bytes()).unwrap_or_default()
    }
}

impl App {
    pub(super) fn icon_rows(&self) -> Vec<PopupRow> {
        let named = groups().into_iter().enumerate().map(|(at, name)| choice(&self.text.t(name), Act::DocForm, &format!("icons-{at}"), false));
        self.doc_lines(&[Do("Tìm biểu tượng…", Act::DocForm, "icons-find"), Rule]).into_iter().chain(named).collect()
    }

    pub(super) fn icon_form(&self, value: &str) {
        if let Some(group) = value.parse::<usize>().ok().and_then(|at| groups().get(at).copied()) {
            return self.ask_icon(group, icons().filter(|icon| icon.group == group).collect());
        }
        self.ask_note_words(("Tìm biểu tượng", "Tên, ví dụ: điện thoại", ""), "Tìm", |app, words| match matching(&words) {
            found if found.is_empty() => app.fail(&app.text.fill("Không có biểu tượng nào khớp “{0}”.", &[&words])),
            found => app.ask_icon("Kết quả tìm", found),
        });
    }

    fn ask_icon(&self, title: &str, found: Vec<Icon>) {
        let names = found.iter().map(|icon| self.text.t(icon.name).into()).collect();
        let pictures = ModelRc::new(VecModel::from(found.iter().map(Icon::shown).collect::<Vec<_>>()));
        self.ask_form(Form {
            title: self.text.t(title).into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![
                FormField { pictures, ..choice_field("Biểu tượng", names) },
                text_field("Màu, ví dụ #2b579a", INK),
                text_field("Kích thước, 16 đến 200 px", USUAL_SIDE),
                text_field("Độ dày nét (1 đến 4)", "2"),
                self.page_choice("Kiểu tô", &FILLS, ""),
            ],
            submit: Box::new(move |app, fields| {
                let ink = fields[1].value.trim();
                let sizes = whole(&fields[2], MOST_SIDE).filter(|side| *side >= LEAST_SIDE).zip(whole(&fields[3], MOST_STROKE));
                let (true, Some((side, stroke))) = (is_color(ink), sizes) else { return Err(app.text.t("Nhập màu dạng #475569, kích thước 16 đến 200 và độ dày 1 đến 4.")) };
                let icon = found[at(&fields[0]).min(found.len() - 1)];
                let source = data_url(&icon.svg(side, ink, stroke, fields[4].picked == 1));
                Ok(Box::new(move |app| {
                    let attrs = Fields::from([("src", source.into()), ("alt", app.text.t(icon.name).into()), ("width", (side as i64).into())]);
                    app.change_doc(|document| document.insert_picture(attrs));
                }))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_icon_draws_and_is_found_without_accents() {
        assert_eq!((icons().count(), groups().len()), (317, 15));
        assert!(icons().all(|icon| office_doc::draws(&data_url(&icon.svg(64.0, INK, 2.0, true)))));
        assert!(matching("dien thoai").iter().any(|icon| icon.name.to_lowercase().contains("điện thoại")));
        assert!(matching("Điện thoại").len() == matching("dien thoai").len());
        assert!(groups().iter().all(|group| icons().filter(|icon| icon.group == *group).count() <= MOST_SHOWN));
    }
}
