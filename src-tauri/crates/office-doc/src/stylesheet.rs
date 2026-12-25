use crate::design::{dress, paint, Styles};
use crate::document::Document;
use crate::format::BlockStyle;
use crate::marks::MarkKind;
use serde_json::{json, Map, Value as Json};

pub type StyleDef = Map<String, Json>;

const STYLES: &str = "styles";
const CUSTOM: &str = "custom";
const PLAIN: &str = "normal";
const QUOTE: &str = "quote";

fn tidy(style: &mut StyleDef, pairs: Vec<(&str, Json)>) {
    for (key, value) in pairs.into_iter().filter(|pair| !pair.1.is_null()) {
        style.insert(key.to_owned(), value);
    }
}

fn whole(number: f64) -> Json {
    if number.fract() == 0.0 { json!(number as i64) } else { json!(number) }
}

fn ticked(on: bool) -> Json {
    if on { json!(true) } else { Json::Null }
}

impl Document {
    pub fn styles(&self) -> Styles {
        self.all_styles()
    }

    pub fn style_name(&self, id: &str) -> Option<String> {
        self.all_styles().get(id)?.get("name")?.as_str().map(str::to_owned)
    }

    pub fn own_styles(&self) -> Vec<(String, String)> {
        let named = |(id, style): (String, Json)| (style[CUSTOM] == json!(true)).then(|| (id, style["name"].as_str().unwrap_or_default().to_owned()));
        self.all_styles().into_iter().filter_map(named).collect()
    }

    pub fn style_here(&self) -> String {
        let Some(format) = self.format() else { return PLAIN.to_owned() };
        match format.style {
            _ if format.quoted => QUOTE.to_owned(),
            BlockStyle::Heading(level) => format!("h{level}"),
            BlockStyle::Named(id) => id,
            BlockStyle::Paragraph | BlockStyle::Code => PLAIN.to_owned(),
        }
    }

    fn picked_look(&self) -> StyleDef {
        let mut look = StyleDef::new();
        let Some(format) = self.format() else { return look };
        let family = |font: String| font.split(',').next().unwrap_or_default().replace(['"', '\''], "").trim().to_owned();
        let shared = vec![
            ("font", format.font().map_or(Json::Null, |font| json!(family(font)))),
            ("size", format.size().map_or(Json::Null, whole)),
            ("color", format.color().map_or(Json::Null, Json::from)),
            ("align", format.align.map_or(Json::Null, |align| json!(align.name()))),
            ("line", format.line_height.map_or(Json::Null, whole)),
        ];
        tidy(&mut look, shared);
        look
    }

    pub fn style_from_here(&self, name: &str) -> StyleDef {
        let mut style = StyleDef::from_iter([("name".to_owned(), json!(name)), (CUSTOM.to_owned(), json!(true))]);
        style.extend(self.picked_look());
        if let Some(format) = self.format() {
            let spaces = vec![
                ("bold", ticked(format.has(MarkKind::Bold))),
                ("italic", ticked(format.has(MarkKind::Italic))),
                ("underline", ticked(format.has(MarkKind::Underline))),
                ("before", format.space_before.map_or(Json::Null, whole)),
                ("after", format.space_after.map_or(Json::Null, whole)),
            ];
            tidy(&mut style, spaces);
        }
        style
    }

    pub fn put_style(&mut self, id: &str, style: StyleDef) {
        let mut styles = self.all_styles();
        styles.insert(id.to_owned(), Json::Object(style));
        self.put_design(Some(styles), &[("styleSet", Json::Null)]);
    }

    pub fn add_style(&mut self, id: &str, style: StyleDef) {
        self.as_one(|document| {
            document.put_style(id, style);
            document.set_block_style(&BlockStyle::Named(id.to_owned()));
        });
    }

    pub fn drop_style(&mut self, id: &str) {
        let mut styles = self.all_styles();
        styles.remove(id);
        self.put_design(Some(styles), &[]);
    }

    pub fn update_style(&mut self) -> String {
        let id = self.style_here();
        let mut style = self.all_styles().get(&id).and_then(Json::as_object).cloned().unwrap_or_default();
        style.extend(self.picked_look());
        if let Some(format) = self.format() {
            for (key, kind) in [("bold", MarkKind::Bold), ("italic", MarkKind::Italic)] {
                if format.has(kind) {
                    style.insert(key.to_owned(), json!(true));
                }
            }
        }
        let name = style.get("name").and_then(Json::as_str).unwrap_or(&id).to_owned();
        let mut own = match self.page().json(STYLES) {
            Some(Json::Object(own)) => own,
            _ => Styles::new(),
        };
        own.insert(id, Json::Object(style));
        self.set_page(STYLES, &Json::Object(own));
        name
    }

    pub fn put_colors(&mut self, id: &str, colors: &Map<String, Json>) {
        let mut styles = self.all_styles();
        paint(&mut styles, colors);
        self.put_design(Some(styles), &[("colorsId", json!(id)), ("themeId", Json::Null)]);
    }

    pub fn put_fonts(&mut self, id: &str, (heading, body): (&str, &str)) {
        let mut styles = self.all_styles();
        dress(&mut styles, &Map::from_iter([("heading".to_owned(), json!(heading))]));
        self.put_design(Some(styles), &[("fontFamily", json!(body)), ("fontsId", json!(id)), ("themeId", Json::Null)]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{paragraphs, place, ready, undone};

    #[test]
    fn a_new_style_takes_the_look_of_the_selection() {
        let mut document = paragraphs(&["một", "hai"]);
        place(&mut document, &[0], 0);
        document.select_all();
        document.set_font_size(Some(15.0));
        document.toggle(MarkKind::Bold);
        let style = document.style_from_here("Kiểu mới");
        assert_eq!(Json::Object(style.clone()), json!({"name": "Kiểu mới", "custom": true, "size": 15, "bold": true}));
        let steps = document.bytes().unwrap();
        document.add_style("st_1", style);
        assert_eq!((document.style_here().as_str(), document.style_name("st_1").as_deref()), ("st_1", Some("Kiểu mới")));
        assert_eq!(document.own_styles(), [("st_1".to_owned(), "Kiểu mới".to_owned())]);
        let kept = ready(&document.bytes().unwrap());
        assert_eq!(kept.page().json("styles").unwrap()["h1"]["size"], 24);
        assert!(document.undo());
        assert_eq!(document.bytes().unwrap(), steps);
        assert!(document.redo());
        document.drop_style("st_1");
        assert!(document.own_styles().is_empty());
    }

    #[test]
    fn updating_a_style_keeps_what_the_selection_does_not_say() {
        let mut document = paragraphs(&["một"]);
        let before = document.bytes().unwrap();
        document.set_block_style(&BlockStyle::Heading(2));
        document.select_all();
        document.set_color(Some("#ff0000"));
        assert_eq!(document.update_style(), "Heading 2");
        let styles = document.page().json("styles").unwrap();
        assert_eq!((styles.as_object().unwrap().len(), &styles["h2"]["color"], &styles["h2"]["size"]), (1, &json!("#ff0000"), &json!(18)));
        undone(&mut document, &before);
    }

    #[test]
    fn own_colours_and_fonts_dress_the_headings() {
        let mut document = paragraphs(&["một"]);
        let colors = json!({"title": "#000001", "subtitle": "#000002", "h1": "#000003", "h2": "#000004", "h3": "#000005", "h4": "#000006", "quote": "#000007"});
        document.put_colors("pal_1", colors.as_object().unwrap());
        document.put_fonts("fonts_1", ("Georgia", "Verdana"));
        let page = document.page();
        let styles = page.json("styles").unwrap();
        assert_eq!((&styles["h5"]["color"], &styles["h6"]["color"], &styles["h1"]["font"]), (&json!("#000006"), &json!("#000005"), &json!("Georgia")));
        assert!(styles["quote"].get("font").is_none());
        assert_eq!((page.text("colorsId").as_deref(), page.text("fontsId").as_deref(), page.text("fontFamily").as_deref()), (Some("pal_1"), Some("fonts_1"), Some("Verdana")));
    }
}
