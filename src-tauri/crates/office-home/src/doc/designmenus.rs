use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{Do, Rule, Title};
use crate::{Act, Popup, PopupRow};
use office_doc::{Design, Document};

const RESET: &str = "reset";
const KINDS: [(&str, Design); 6] = [("theme", Design::Theme), ("colors", Design::Colors), ("fonts", Design::Fonts), ("gap", Design::Gap), ("effect", Design::Effect), ("set", Design::Set)];

impl App {
    fn doc_design_choices(&self, wanted: Design) -> Vec<PopupRow> {
        let now = self.with_writing(|writing| writing.document.design(wanted)).unwrap_or_default();
        let key = KINDS.iter().find(|kind| kind.1 == wanted).map_or("", |kind| kind.0);
        wanted.choices().iter().map(|(id, label)| choice(&self.text.t(label), Act::DocTheme, &format!("{key}={id}"), *id == now)).collect()
    }

    pub(super) fn doc_design_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let title = |label: &'static str| self.doc_lines(&[Title(label)]);
        match popup {
            Popup::ThemeColors => [self.doc_design_choices(Design::Colors), self.doc_lines(&[Rule, Do("Tuỳ chỉnh màu…", Act::DocText, "colors")])].concat(),
            Popup::ThemeFonts => [self.doc_design_choices(Design::Fonts), self.doc_lines(&[Rule, Do("Tuỳ chỉnh phông…", Act::DocText, "fonts")])].concat(),
            Popup::Gaps => self.doc_design_choices(Design::Gap),
            _ => [
                title("Chủ đề"),
                self.doc_design_choices(Design::Theme),
                title("Bộ kiểu"),
                self.doc_design_choices(Design::Set),
                title("Hiệu ứng"),
                self.doc_design_choices(Design::Effect),
                self.doc_lines(&[Rule, Do("Đặt lại về chủ đề mặc định", Act::DocTheme, RESET)]),
            ]
            .concat(),
        }
    }

    pub(super) fn apply_doc_design(&self, value: &str) {
        if value == RESET {
            return self.change_doc(Document::reset_design);
        }
        let Some((key, id)) = value.split_once('=') else { return };
        if let Some((_, design)) = KINDS.iter().find(|kind| kind.0 == key) {
            self.change_doc(|document| {
                document.apply_design(*design, id);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{stored, writing};
    use crate::{Act, Popup};
    use slint::Model;

    #[test]
    fn the_design_menus_dress_the_whole_document() {
        let (bench, id) = writing();
        for (popup, rows) in [(Popup::Themes, 35), (Popup::ThemeColors, 12), (Popup::ThemeFonts, 12), (Popup::Gaps, 6)] {
            bench.app.fill_popup(popup);
            assert!(bench.app.editor().get_rows().row_count() >= rows, "{popup:?}");
        }
        for value in ["theme=ion", "gap=double", "effect=shadow"] {
            bench.act(Act::DocTheme, value);
        }
        bench.app.fill_popup(Popup::ThemeColors);
        assert_eq!(bench.app.editor().get_rows().iter().filter(|row| row.on).count(), 1);
        bench.act(Act::Save, "");
        let kept = stored(&bench, &id);
        let word = |key: &str| kept.page().text(key).unwrap_or_default();
        assert_eq!((word("themeId"), word("colorsId"), word("spacingId"), word("effect")), ("ion".into(), "blue-green".into(), "double".into(), "shadow".into()));
        bench.act(Act::DocTheme, "reset");
        assert!(bench.app.with_writing(|writing| !writing.document.page().has("themeId")).unwrap());
    }
}
