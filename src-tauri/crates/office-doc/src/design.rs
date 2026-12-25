use crate::document::Document;
use serde::Deserialize;
use serde_json::{Map, Value as Json};

const CATALOG: &str = include_str!("design.json");
const FIRST: &str = "office";
const HEADINGS: [&str; 8] = ["title", "subtitle", "h1", "h2", "h3", "h4", "h5", "h6"];
const PAINTED: [(&str, &str); 9] = [("title", "title"), ("subtitle", "subtitle"), ("h1", "h1"), ("h2", "h2"), ("h3", "h3"), ("h4", "h4"), ("h5", "h4"), ("h6", "h3"), ("quote", "quote")];
const CHOICES: [&str; 5] = ["themeId", "colorsId", "fontsId", "spacingId", "effect"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Design {
    Theme,
    Colors,
    Fonts,
    Gap,
    Effect,
    Set,
}

impl Design {
    fn key(self) -> &'static str {
        match self {
            Self::Theme => "themeId",
            Self::Colors => "colorsId",
            Self::Fonts => "fontsId",
            Self::Gap => "spacingId",
            Self::Effect => "effect",
            Self::Set => "styleSet",
        }
    }

    fn entries(self) -> Vec<Map<String, Json>> {
        let catalog: Catalog = serde_json::from_str(CATALOG).unwrap_or_default();
        match self {
            Self::Theme => catalog.themes,
            Self::Colors => catalog.colors,
            Self::Fonts => catalog.fonts,
            Self::Gap => catalog.gaps,
            Self::Effect => catalog.effects,
            Self::Set => catalog.sets,
        }
    }

    fn entry(self, id: &str) -> Option<Map<String, Json>> {
        self.entries().into_iter().find(|entry| entry["id"] == id)
    }

    pub fn choices(self) -> Vec<(String, String)> {
        let word = |json: &Json| json.as_str().unwrap_or_default().to_owned();
        self.entries().iter().map(|entry| (word(&entry["id"]), word(&entry["label"]))).collect()
    }
}

#[derive(Default, Deserialize)]
struct Catalog {
    themes: Vec<Map<String, Json>>,
    colors: Vec<Map<String, Json>>,
    fonts: Vec<Map<String, Json>>,
    gaps: Vec<Map<String, Json>>,
    effects: Vec<Map<String, Json>>,
    sets: Vec<Map<String, Json>>,
}

pub(crate) type Styles = Map<String, Json>;
type Settings = Vec<(&'static str, Json)>;

fn put(styles: &mut Styles, style: &str, (key, value): (&str, &Json)) {
    if let Some(Json::Object(style)) = styles.get_mut(style) {
        style.insert(key.to_owned(), value.clone());
    }
}

pub(crate) fn paint(styles: &mut Styles, colors: &Map<String, Json>) {
    PAINTED.iter().for_each(|(style, from)| put(styles, style, ("color", &colors[*from])));
}

pub(crate) fn dress(styles: &mut Styles, fonts: &Map<String, Json>) {
    HEADINGS.iter().for_each(|style| put(styles, style, ("font", &fonts["heading"])));
}

fn settings(design: Design, id: &str, styles: &mut Styles) -> Option<Settings> {
    let entry = design.entry(id)?;
    let named = |keys: &[&'static str]| keys.iter().map(|key| (*key, Json::Null)).collect::<Settings>();
    let mut found = match design {
        Design::Theme => {
            let (colors, fonts) = (Design::Colors.entry(entry["colors"].as_str()?)?, Design::Fonts.entry(entry["fonts"].as_str()?)?);
            paint(styles, &colors);
            dress(styles, &fonts);
            vec![("fontFamily", fonts["body"].clone()), ("colorsId", colors["id"].clone()), ("fontsId", fonts["id"].clone())]
        }
        Design::Colors => {
            paint(styles, &entry);
            named(&["themeId"])
        }
        Design::Fonts => {
            dress(styles, &entry);
            vec![("fontFamily", entry["body"].clone()), ("themeId", Json::Null)]
        }
        Design::Gap => {
            ["after", "line"].iter().for_each(|key| put(styles, "normal", (key, &entry[*key])));
            Vec::new()
        }
        Design::Effect => Vec::new(),
        Design::Set => {
            styles.clone_from(entry["styles"].as_object()?);
            let kept = CHOICES.iter().filter(|key| **key != "effect").copied().collect::<Vec<_>>();
            [vec![("fontFamily", entry["font"].clone()), ("fontSize", entry["size"].clone())], named(&kept)].concat()
        }
    };
    found.push((design.key(), id.into()));
    Some(found)
}

impl Document {
    pub(crate) fn all_styles(&self) -> Styles {
        let mut styles: Styles = Design::Set.entry(FIRST).and_then(|set| set["styles"].as_object().cloned()).unwrap_or_default();
        if let Some(Json::Object(own)) = self.page().json("styles") {
            styles.extend(own);
        }
        styles
    }

    pub(crate) fn put_design(&mut self, styles: Option<Styles>, settings: &[(&'static str, Json)]) {
        let gone: Vec<&str> = settings.iter().filter(|setting| setting.1.is_null()).map(|setting| setting.0).collect();
        self.change_page(|page| {
            *page = page.without(&gone);
            settings.iter().filter(|setting| !setting.1.is_null()).for_each(|(key, value)| page.set(key, value));
            if let Some(styles) = styles {
                page.set("styles", &Json::Object(styles));
            }
        });
    }

    pub fn design(&self, design: Design) -> String {
        let usual = match design {
            Design::Set => FIRST,
            Design::Effect => "none",
            _ => "",
        };
        self.page().text(design.key()).unwrap_or_else(|| usual.to_owned())
    }

    pub fn apply_design(&mut self, design: Design, id: &str) -> bool {
        let mut styles = self.all_styles();
        let Some(settings) = settings(design, id, &mut styles) else { return false };
        self.put_design((design != Design::Effect).then_some(styles), &settings);
        true
    }

    pub fn reset_design(&mut self) {
        self.as_one(|document| {
            document.apply_design(Design::Set, FIRST);
            document.put_design(None, &CHOICES.map(|key| (key, Json::Null)));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{paragraphs, ready, undone};
    use crate::view_tests::Screen;

    const ALL: [Design; 6] = [Design::Theme, Design::Colors, Design::Fonts, Design::Gap, Design::Effect, Design::Set];

    #[test]
    fn every_choice_can_be_applied_and_taken_back() {
        let mut document = paragraphs(&["a"]);
        let before = document.bytes().unwrap();
        for design in ALL {
            let choices = design.choices();
            assert!(choices.len() >= 6, "{design:?}");
            for (id, label) in choices {
                assert!(!label.is_empty() && document.apply_design(design, &id), "{design:?} {id}");
                assert_eq!(document.design(design), id);
            }
        }
        assert!(!document.apply_design(Design::Theme, "unknown"));
        document.reset_design();
        assert!(CHOICES.iter().all(|key| !document.page().has(key)) && document.design(Design::Set) == "office");
        undone(&mut document, &before);
    }

    #[test]
    fn a_theme_changes_headings_and_keeps_own_styles() {
        let mut document = paragraphs(&["a"]);
        document.set_page("styles", &serde_json::json!({"mine": {"name": "Mine", "size": 9}, "h1": {"name": "H", "size": 40, "color": "#123456"}}));
        document.apply_design(Design::Theme, "facet");
        document.apply_design(Design::Gap, "double");
        let kept = ready(&document.bytes().unwrap());
        let styles = kept.page().json("styles").unwrap();
        assert_eq!((&styles["h1"]["size"], &styles["h1"]["color"], &styles["h1"]["font"], &styles["mine"]["size"]), (&40.into(), &"#166534".into(), &"Century Gothic".into(), &9.into()));
        assert_eq!((&styles["normal"]["line"], &styles["quote"]["color"], styles["quote"].get("font")), (&2.into(), &"#166534".into(), None));
        assert_eq!(styles["normal"]["name"], "Normal");
        let mut screen = Screen::new(&kept);
        screen.paint(&kept);
        assert_eq!(screen.view.sheet.style("h1").color.unwrap().green, 0x65);
    }
}
