use std::collections::HashMap;

const ENGLISH: &str = include_str!("en.json");

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Language {
    #[default]
    Vietnamese,
    English,
}

#[derive(Default)]
pub struct Translator {
    dictionary: HashMap<String, String>,
}

impl Translator {
    pub fn new(language: Language) -> Self {
        let dictionary = match language {
            Language::Vietnamese => HashMap::new(),
            Language::English => serde_json::from_str(ENGLISH).unwrap_or_default(),
        };
        Self { dictionary }
    }

    pub fn code(&self) -> &'static str {
        if self.dictionary.is_empty() { "vi" } else { "en" }
    }

    pub fn t(&self, text: &str) -> String {
        self.dictionary.get(text).map_or_else(|| text.to_owned(), Clone::clone)
    }

    pub fn fill(&self, pattern: &str, values: &[&str]) -> String {
        let pattern = self.t(pattern);
        let mut filled = String::with_capacity(pattern.len());
        let mut rest = pattern.as_str();
        while let Some((before, after)) = rest.split_once('{') {
            filled.push_str(before);
            let value = after.split_once('}').and_then(|(index, tail)| Some((values.get(index.parse::<usize>().ok()?)?, tail)));
            rest = match value {
                Some((value, tail)) => {
                    filled.push_str(value);
                    tail
                }
                None => {
                    filled.push('{');
                    after
                }
            };
        }
        filled + rest
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quoted(source: &str) -> Vec<String> {
        let screen = source.split("#[cfg(test)]").next().unwrap_or_default().replace("\\\"", "\u{1}");
        screen.split('"').skip(1).step_by(2).map(|text| text.replace('\u{1}', "\"").replace(r"\\", "\u{2}").replace(r"\n", "\n").replace('\u{2}', r"\")).collect()
    }

    fn is_vietnamese(text: &str) -> bool {
        text.chars().any(|letter| ('À'..='ỹ').contains(&letter))
    }

    #[test]
    fn values_with_braces_stay_as_typed() {
        let text = Translator::default();
        assert_eq!(text.fill("{0} khớp “{1}”", &["2", "{0}"]), "2 khớp “{0}”");
        assert_eq!(text.fill("a { b {9}", &[]), "a { b {9}");
    }

    #[test]
    fn every_text_on_screen_has_an_english_version() {
        let sources = [
            include_str!("../ui/home.slint"),
            include_str!("../ui/parts.slint"),
            include_str!("../ui/dialogs.slint"),
            include_str!("../ui/overlays.slint"),
            include_str!("app.rs"),
            include_str!("actions.rs"),
            include_str!("library.rs"),
            include_str!("messages.rs"),
            include_str!("../ui/sheet.slint"),
            include_str!("../ui/editor-parts.slint"),
            include_str!("../ui/editor-state.slint"),
            include_str!("../ui/editor.slint"),
            include_str!("../ui/pdf.slint"),
            include_str!("../ui/slide.slint"),
            include_str!("../ui/doc.slint"),
            include_str!("desk/menus.rs"),
            include_str!("doc/act.rs"),
            include_str!("doc/clip.rs"),
            include_str!("doc/designmenus.rs"),
            include_str!("../../office-doc/src/design.json"),
            include_str!("doc/drawing.rs"),
            include_str!("doc/equations.rs"),
            include_str!("doc/figureforms.rs"),
            include_str!("doc/figures/charts.json"),
            include_str!("doc/figures/diagrams.json"),
            include_str!("doc/find.rs"),
            include_str!("doc/inking.rs"),
            include_str!("doc/format.rs"),
            include_str!("doc/forms.rs"),
            include_str!("doc/guardforms.rs"),
            include_str!("doc/keys.rs"),
            include_str!("doc/mailforms.rs"),
            include_str!("doc/menus.rs"),
            include_str!("doc/mergefinish.rs"),
            include_str!("doc/mergeforms.rs"),
            include_str!("doc/mergelist.rs"),
            include_str!("doc/mergepane.rs"),
            include_str!("doc/mod.rs"),
            include_str!("doc/blocks.rs"),
            include_str!("doc/iconforms.rs"),
            include_str!("doc/insertforms.rs"),
            include_str!("doc/penforms.rs"),
            include_str!("doc/readytables.rs"),
            include_str!("../ui/form-parts.slint"),
            include_str!("doc/page.rs"),
            include_str!("doc/pagemenus.rs"),
            include_str!("doc/picmenus.rs"),
            include_str!("doc/pictures.rs"),
            include_str!("doc/picturetools.rs"),
            include_str!("doc/pointer.rs"),
            include_str!("doc/refforms.rs"),
            include_str!("doc/refmenus.rs"),
            include_str!("doc/refs.rs"),
            include_str!("doc/review.rs"),
            include_str!("doc/reviewpane.rs"),
            include_str!("doc/ribbon.rs"),
            include_str!("doc/show.rs"),
            include_str!("doc/tabletools.rs"),
            include_str!("doc/wordart.rs"),
            include_str!("doc/quickmenu.rs"),
            include_str!("doc/shortcuts.rs"),
            include_str!("doc/styleforms.rs"),
            include_str!("doc/wordforms.rs"),
            include_str!("doc/wordtools.rs"),
            include_str!("desk/ask.rs"),
            include_str!("desk/clipboard.rs"),
            include_str!("desk/files.rs"),
            include_str!("desk/mod.rs"),
            include_str!("desk/paper.rs"),
            include_str!("desk/recovery.rs"),
            include_str!("desk/ribbon.rs"),
            include_str!("desk/save.rs"),
            include_str!("desk/show.rs"),
            include_str!("pdf/act.rs"),
            include_str!("pdf/edit.rs"),
            include_str!("pdf/export.rs"),
            include_str!("pdf/forms.rs"),
            include_str!("pdf/keys.rs"),
            include_str!("pdf/mod.rs"),
            include_str!("pdf/paint.rs"),
            include_str!("pdf/ribbon.rs"),
            include_str!("pdf/show.rs"),
            include_str!("pdf/words.rs"),
            include_str!("sheet/act.rs"),
            include_str!("sheet/cells.rs"),
            include_str!("sheet/entry.rs"),
            include_str!("sheet/export.rs"),
            include_str!("sheet/find.rs"),
            include_str!("sheet/forms.rs"),
            include_str!("sheet/grid.rs"),
            include_str!("sheet/keys.rs"),
            include_str!("sheet/menus.rs"),
            include_str!("sheet/mod.rs"),
            include_str!("sheet/pointer.rs"),
            include_str!("sheet/ribbon.rs"),
            include_str!("sheet/show.rs"),
            include_str!("sheet/style.rs"),
            include_str!("slide/act.rs"),
            include_str!("slide/clip.rs"),
            include_str!("slide/format.rs"),
            include_str!("slide/forms.rs"),
            include_str!("slide/keys.rs"),
            include_str!("slide/menus.rs"),
            include_str!("slide/mod.rs"),
            include_str!("slide/pointer.rs"),
            include_str!("slide/present.rs"),
            include_str!("slide/ribbon.rs"),
            include_str!("slide/show.rs"),
            include_str!("slide/text_tools.rs"),
            include_str!("slide/tools.rs"),
            include_str!("../ui/slide-state.slint"),
            include_str!("../ui/slide-pane.slint"),
            include_str!("../ui/slide-show.slint"),
            include_str!("slide/draw_tools.rs"),
            include_str!("slide/comment_tools.rs"),
            include_str!("slide/deck_tools.rs"),
            include_str!("slide/design_tools.rs"),
            include_str!("slide/pane.rs"),
            include_str!("slide/picture_tools.rs"),
            include_str!("slide/show_tools.rs"),
            include_str!("slide/table_tools.rs"),
            include_str!("slide/effect_tools.rs"),
            include_str!("slide/pen_tools.rs"),
            include_str!("slide/preview.rs"),
            include_str!("slide/setup_tools.rs"),
            include_str!("slide/show_marks.rs"),
            include_str!("slide/timing_tools.rs"),
            include_str!("slide/compare_tools.rs"),
            include_str!("slide/review_tools.rs"),
            include_str!("slide/sounds.rs"),
            include_str!("slide/thumbs.rs"),
            include_str!("slide/object_tools.rs"),
            include_str!("slide/insert_tools.rs"),
            include_str!("slide/brand_tools.rs"),
            include_str!("slide/view_tools.rs"),
            include_str!("desk/doc_export.rs"),
            include_str!("desk/export.rs"),
            include_str!("desk/deck_export.rs"),
            include_str!("slide/show_extras.rs"),
            include_str!("../ui/slide-extras.slint"),
            include_str!("../ui/slide-views.slint"),
            include_str!("../../office-slide/src/tone.rs"),
        ];
        let english = Translator::new(Language::English);
        let missing: Vec<String> = sources.into_iter().flat_map(quoted).filter(|text| is_vietnamese(text) && !english.dictionary.contains_key(text)).collect();
        assert!(missing.is_empty(), "no English text for {missing:?}");
    }
}
