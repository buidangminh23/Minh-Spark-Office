use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::sheet::color;
use crate::{Popup, PopupRow};
use office_slide::{background_styles, is_dark, themes, Aspect, Effects, ElementChange, BRANDS, COLOR_SCHEMES, FONT_PAIRS, VARIANTS};

const WHITE: &str = "#FFFFFF";
const GRADIENTS: [(&str, &str, &str); 8] = [
    ("Hoàng hôn", "#FF6B6B", "#FFE66D"),
    ("Biển xanh", "#0072FF", "#00C6FF"),
    ("Rừng ngọc", "#0575E6", "#00F260"),
    ("Bình minh", "#F857A6", "#FF5858"),
    ("Tím khói", "#8E2DE2", "#4A00E0"),
    ("Than chì", "#232526", "#414345"),
    ("Hổ phách", "#F7971E", "#FFD200"),
    ("Thanh lịch", "#E0EAFC", "#CFDEF3"),
];

fn blend(index: usize) -> Option<String> {
    GRADIENTS.get(index).map(|(_, from, to)| format!("linear-gradient(135deg, {from} 0%, {to} 100%)"))
}

pub(super) fn swatch(row: PopupRow, back: &str, ink: &str) -> PopupRow {
    PopupRow { back: color(back), ink: color(ink), ..row }
}

impl App {
    pub(super) fn design_tool(&self, name: &str, given: &str) -> bool {
        let index = || given.parse::<usize>().unwrap_or(usize::MAX);
        match name {
            "theme" => self.take_theme(given),
            "variant" => self.restyle_deck(|deck, slide| deck.document.set_variant(slide, index().min(VARIANTS.len() - 1))),
            "colors" => self.restyle_deck(|deck, slide| deck.document.set_color_scheme(slide, COLOR_SCHEMES.iter().find(|scheme| scheme.id == given))),
            "brand" => BRANDS.get(index()).into_iter().for_each(|(_, colors)| self.restyle_deck(|deck, slide| deck.document.set_brand(slide, *colors))),
            "fonts" => FONT_PAIRS.iter().filter(|pair| pair.id == given).for_each(|pair| self.restyle_deck(|deck, slide| deck.document.set_font_pair(slide, pair))),
            "effects" => Effects::read(given).into_iter().for_each(|effects| self.restyle_deck(|deck, slide| deck.document.set_effects(slide, effects))),
            "size" => self.resize_deck(Aspect::read(Some(given))),
            "backdrop" => self.restyle_deck(|deck, slide| match background_styles(&deck.document.look()).get(index()) {
                Some((kind, value)) => deck.document.set_background_style(slide, (kind, value)),
                None => Ok(()),
            }),
            "backdrop-blend" => blend(index()).into_iter().for_each(|value| self.restyle_deck(|deck, slide| deck.document.set_background_style(slide, ("gradient", &value)))),
            "graphics" => self.restyle_deck(|deck, slide| {
                let hidden = deck.document.hides_graphics(slide);
                deck.document.hide_graphics(slide, !hidden)
            }),
            "blend" => blend(index()).into_iter().for_each(|value| self.change_picked(&ElementChange::Gradient(value))),
            _ => return false,
        }
        true
    }

    pub(super) fn restyle_deck(&self, work: impl FnOnce(&mut super::Deck, usize) -> Result<(), office_slide::SlideError>) {
        self.end_text();
        self.change_deck(|deck, _| {
            let slide = deck.view.slide();
            work(deck, slide)
        });
    }

    fn take_theme(&self, id: &str) {
        let Some(theme) = themes().iter().find(|theme| theme.id == id) else { return };
        self.restyle_deck(|deck, slide| deck.document.set_theme(slide, id));
        self.tell(&self.text.fill("Đã áp dụng chủ đề \"{0}\"", &[theme.name]));
    }

    fn resize_deck(&self, aspect: Aspect) {
        self.restyle_deck(|deck, _| deck.document.set_aspect(aspect));
        self.slides_screen.painted.borrow_mut().clear();
        self.fit_deck();
        self.show_deck();
    }

    fn palette_rows(&self, current: &str) -> Vec<PopupRow> {
        let from_logo = tool_row(&self.text.t("Lấy màu từ logo…"), "logo-colors", false);
        let schemes = COLOR_SCHEMES.iter().map(|scheme| swatch(tool_row(&self.text.t(scheme.label), &format!("colors:{}", scheme.id), scheme.id == current), scheme.colors[0], WHITE));
        let brands = BRANDS.iter().enumerate().map(|(index, (label, colors))| swatch(tool_row(&self.text.t(label), &format!("brand:{index}"), false), colors[0], WHITE));
        [tool_row(&self.text.t("Khôi phục màu của chủ đề"), "colors:", current.is_empty()), heading(self.text.t("Bảng màu"))].into_iter().chain(schemes).chain([heading(self.text.t("Bảng màu thương hiệu"))]).chain(brands).chain([from_logo]).collect()
    }

    pub(super) fn design_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let now = |key: &str| self.with_deck(|deck| deck.document.override_of(key)).flatten().unwrap_or_default();
        match popup {
            Popup::SlideThemes => {
                let current = self.with_deck(|deck| deck.document.theme_id()).unwrap_or_default();
                themes().iter().map(|theme| swatch(tool_row(&self.text.t(theme.name), &format!("theme:{}", theme.id), theme.id == current), theme.background, theme.title)).collect()
            }
            Popup::SlideVariants => {
                let (variant, effects) = (now("variant").parse::<usize>().unwrap_or_default(), now("effects"));
                let variants = VARIANTS.iter().enumerate().map(|(index, label)| tool_row(&self.text.t(label), &format!("variant:{index}"), index == variant));
                let effects = Effects::ALL.iter().map(|(_, id, label)| tool_row(&self.text.t(label), &format!("effects:{id}"), *id == effects));
                variants.chain([heading(self.text.t("Hiệu ứng"))]).chain(effects).collect()
            }
            Popup::SlidePalettes => {
                self.palette_rows(&now("colorSchemeId"))
            }
            Popup::SlideFonts => {
                let current = now("fonts");
                FONT_PAIRS.iter().map(|pair| tool_row(&format!("{} · {}", self.text.t(pair.label), pair.title), &format!("fonts:{}", pair.id), pair.id == current)).collect()
            }
            Popup::SlideSize => {
                let current = self.with_deck(|deck| deck.document.aspect());
                Aspect::ALL.iter().map(|(aspect, label)| tool_row(&self.text.t(label), &format!("size:{}", aspect.name()), Some(*aspect) == current)).collect()
            }
            Popup::SlideBackdrop => self.backdrop_rows(),
            Popup::SlideGradient => self.blend_rows("blend"),
            _ => Vec::new(),
        }
    }

    fn blend_rows(&self, name: &str) -> Vec<PopupRow> {
        GRADIENTS.iter().enumerate().map(|(index, (label, from, _))| swatch(tool_row(&self.text.t(label), &format!("{name}:{index}"), false), from, if index + 1 == GRADIENTS.len() { "#0F172A" } else { WHITE })).collect()
    }

    fn backdrop_rows(&self) -> Vec<PopupRow> {
        let Some((styles, hidden)) = self.with_deck(|deck| (background_styles(&deck.document.look()), deck.document.hides_graphics(deck.view.slide()))) else { return Vec::new() };
        let plain = styles.iter().enumerate().map(|(index, (kind, value))| {
            let row = tool_row(&self.text.fill("Kiểu {0}", &[&(index + 1).to_string()]), &format!("backdrop:{index}"), false);
            if *kind == "solid" { swatch(row, value, if is_dark(value) { WHITE } else { "#0F172A" }) } else { row }
        });
        let title = heading(self.text.t("Kiểu nền"));
        let graphics = if hidden { "Hiện đồ họa nền" } else { "Ẩn đồ họa nền (đầu/chân trang, logo)" };
        let after = [Line::Rule, Line::Do("Áp kiểu nền hiện tại cho tất cả trang", crate::Act::BackgroundAll, ""), tool(graphics, "graphics")];
        std::iter::once(title).chain(plain).chain([heading(self.text.t("Mẫu Gradient"))]).chain(self.blend_rows("backdrop-blend")).chain(self.lines(&after)).collect()
    }
}
