use crate::color::color;
use crate::document::{Aspect, Document, Focus, Grouping, Slides};
use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::layouts::restyled;
use crate::palette_table::{ColorScheme, FontPair};
use crate::slide::Slide;
use crate::themes::{is_dark, themes, Look};
use office_paint::Color;
use std::sync::Arc;

pub const VARIANTS: [&str; 4] = ["Gốc", "Đảo màu nhấn", "Đảo nền sáng/tối", "Nhấn phụ"];
const OVERRIDES: &str = "themeOverrides";
const COLOR_KEYS: [&str; 5] = ["primaryColor", "secondaryColor", "accentColor", "titleColor", "textColor"];
const READABLE: f64 = 4.5;
const LIGHT_INK: &str = "#F8FAFC";
const DARK_INK: &str = "#0F172A";
const WHITE_CARD_ON: &str = "#F8FAFC";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effects {
    None,
    Subtle,
    Moderate,
    Intense,
}

impl Effects {
    pub const ALL: [(Self, &'static str, &'static str); 4] = [(Self::None, "none", "Không hiệu ứng"), (Self::Subtle, "subtle", "Tinh tế"), (Self::Moderate, "moderate", "Vừa phải"), (Self::Intense, "intense", "Mạnh")];

    pub fn read(text: &str) -> Option<Self> {
        Self::ALL.iter().find(|(_, id, _)| *id == text).map(|(effects, _, _)| *effects)
    }

    fn name(self) -> &'static str {
        Self::ALL[self as usize].1
    }

    fn write(self, fields: &mut Fields) -> Result<(), SlideError> {
        let shadow = match self {
            Self::None => None,
            Self::Subtle => Some((6.0, 2.0, "rgba(15,23,42,0.18)")),
            Self::Moderate => Some((14.0, 6.0, "rgba(15,23,42,0.28)")),
            Self::Intense => Some((26.0, 12.0, "rgba(15,23,42,0.42)")),
        };
        fields.set("shapeShadow", &shadow.is_some())?;
        if let Some((blur, down, ink)) = shadow {
            fields.set_number("shadowBlur", blur)?;
            fields.set_number("shadowOffsetY", down)?;
            fields.set("shadowColor", ink)?;
        }
        fields.set("glow", &(self == Self::Intense))
    }
}

fn solid(value: &str) -> (&'static str, String) {
    ("solid", value.to_owned())
}

fn gradient(value: String) -> (&'static str, String) {
    ("gradient", value)
}

pub fn background_styles(look: &Look) -> [(&'static str, String); 12] {
    let pick = |dark: &'static str, light: &'static str| if is_dark(&look.background) { dark } else { light };
    let Look { primary, secondary, accent, background, title, .. } = look;
    [
        solid(background),
        solid(pick("#1E293B", "#F1F5F9")),
        solid(pick("#F8FAFC", "#0F172A")),
        solid(primary),
        gradient(format!("linear-gradient(180deg, {background} 0%, {} 100%)", pick("#1E293B", "#E2E8F0"))),
        gradient(format!("linear-gradient(135deg, {primary} 0%, {secondary} 100%)")),
        gradient(format!("radial-gradient(circle at 30% 20%, {background} 0%, {} 100%)", pick("#020617", "#CBD5E1"))),
        gradient(format!("linear-gradient(135deg, {accent} 0%, {primary} 100%)")),
        gradient(format!("linear-gradient(90deg, {title} 0%, {primary} 100%)")),
        gradient(format!("linear-gradient(180deg, #FFFFFF 0%, {secondary}33 100%)")),
        gradient(format!("linear-gradient(160deg, #0F172A 0%, {primary} 140%)")),
        gradient(format!("repeating-linear-gradient(45deg, {background} 0 14px, {} 14px 28px)", pick("#111827", "#F1F5F9"))),
    ]
}

fn luminance(color: Color) -> f64 {
    let channel = |value: u8| {
        let share = f64::from(value) / 255.0;
        if share <= 0.03928 { share / 12.92 } else { ((share + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
}

fn contrast(ink: &str, paper: &str) -> f64 {
    let (Some(ink), Some(paper)) = (color(ink), color(paper)) else { return 0.0 };
    let (one, other) = (luminance(ink), luminance(paper));
    (one.max(other) + 0.05) / (one.min(other) + 0.05)
}

fn readable_ink<'a>(paper: &str, preferred: &'a str) -> &'a str {
    if contrast(preferred, paper) >= READABLE {
        preferred
    } else if contrast(LIGHT_INK, paper) >= contrast(DARK_INK, paper) {
        LIGHT_INK
    } else {
        DARK_INK
    }
}

pub(crate) fn background_of(kind: &str, value: &str) -> Result<Fields, SlideError> {
    let mut background = Fields::default();
    background.set("type", kind)?;
    background.set("value", value)?;
    Ok(background)
}

fn on_background(slides: &[Arc<Slide>], value: &str) -> Result<Slides, SlideError> {
    let background = background_of("solid", value)?;
    let repaint = |slide: &Arc<Slide>| {
        let mut slide = slide.as_ref().clone();
        slide.fields.set("background", &background)?;
        Ok(slide.into())
    };
    slides.iter().map(repaint).collect()
}

impl Document {
    fn overrides(&self) -> Fields {
        self.deck.get(OVERRIDES).unwrap_or_default()
    }

    fn restyled_slides(&self, deck: &Fields) -> Result<Slides, SlideError> {
        let (from, to) = (self.look(), Look::of(deck));
        self.slides.iter().map(|slide| restyled(slide, &from, &to).map(Arc::new)).collect()
    }

    fn restyle(&mut self, slide: usize, change: impl FnOnce(&mut Fields) -> Result<(), SlideError>) -> Result<(), SlideError> {
        let (mut deck, mut overrides) = (self.deck.clone(), self.overrides());
        change(&mut overrides)?;
        deck.set(OVERRIDES, &overrides)?;
        let slides = self.restyled_slides(&deck)?;
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn theme_id(&self) -> String {
        self.deck.text("themeId").unwrap_or_default()
    }

    pub fn override_of(&self, key: &str) -> Option<String> {
        let overrides = self.overrides();
        match key {
            "fonts" => overrides.get::<Fields>("fonts")?.text("id"),
            _ => overrides.text(key).or_else(|| overrides.number(key).map(|number| number.to_string())),
        }
    }

    pub fn set_theme(&mut self, slide: usize, id: &str) -> Result<(), SlideError> {
        let Some(theme) = themes().iter().find(|theme| theme.id == id) else { return Ok(()) };
        let mut deck = self.deck.clone();
        deck.set("themeId", theme.id)?;
        deck.remove(OVERRIDES);
        let slides = on_background(&self.restyled_slides(&deck)?, theme.background)?;
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn set_variant(&mut self, slide: usize, variant: usize) -> Result<(), SlideError> {
        self.restyle(slide, |overrides| overrides.set("variant", &variant.min(VARIANTS.len() - 1)))
    }

    pub fn set_color_scheme(&mut self, slide: usize, scheme: Option<&ColorScheme>) -> Result<(), SlideError> {
        self.restyle(slide, |overrides| {
            let Some(scheme) = scheme else {
                overrides.remove("colorSchemeId");
                overrides.remove("colors");
                return Ok(());
            };
            let mut colors = overrides.get::<Fields>("colors").unwrap_or_default();
            for (key, value) in COLOR_KEYS.iter().zip(scheme.colors) {
                colors.set(key, value)?;
            }
            overrides.set("colorSchemeId", scheme.id)?;
            overrides.set("colors", &colors)
        })
    }

    pub fn set_font_pair(&mut self, slide: usize, pair: &FontPair) -> Result<(), SlideError> {
        let stack = |family: &str| format!("'{family}', 'Segoe UI', sans-serif");
        self.restyle(slide, |overrides| {
            let mut fonts = Fields::default();
            fonts.set("id", pair.id)?;
            fonts.set("titleFont", &stack(pair.title))?;
            fonts.set("bodyFont", &stack(pair.body))?;
            overrides.set("fonts", &fonts)
        })
    }

    pub fn set_brand(&mut self, slide: usize, [primary, secondary, accent, dark, light]: [&str; 5]) -> Result<(), SlideError> {
        let ink = readable_ink(light, dark);
        let card = if light.eq_ignore_ascii_case(WHITE_CARD_ON) { "#FFFFFF" } else { light };
        let (mut deck, mut overrides) = (self.deck.clone(), self.overrides());
        let mut colors = overrides.get::<Fields>("colors").unwrap_or_default();
        for (key, value) in COLOR_KEYS.iter().zip([primary, secondary, accent, ink, ink]).chain([(&"backgroundColor", light), (&"cardBackground", card)]) {
            colors.set(key, value)?;
        }
        overrides.set("colors", &colors)?;
        deck.set(OVERRIDES, &overrides)?;
        let slides = on_background(&self.restyled_slides(&deck)?, light)?;
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn set_effects(&mut self, slide: usize, effects: Effects) -> Result<(), SlideError> {
        let (mut deck, mut overrides) = (self.deck.clone(), self.overrides());
        overrides.set("effects", effects.name())?;
        deck.set(OVERRIDES, &overrides)?;
        let mut slides = self.slides.clone();
        for slide in &mut slides {
            for element in &mut Arc::make_mut(slide).elements {
                if matches!(element.fields.text("type").as_deref(), Some("shape" | "image" | "smartart")) {
                    let mut fields = element.fields.clone();
                    effects.write(&mut fields)?;
                    *element = Element::new(fields)?.into();
                }
            }
        }
        self.apply_all(Grouping::Alone, Focus { slide, elements: Vec::new() }, (deck, slides));
        Ok(())
    }

    pub fn set_aspect(&mut self, aspect: Aspect) -> Result<(), SlideError> {
        self.edit_deck(|deck| deck.set("aspectRatio", aspect.name()))
    }

    pub fn set_background_style(&mut self, index: usize, (kind, value): (&str, &str)) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        slide.fields.set("background", &background_of(kind, value)?)?;
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }

    pub fn hides_graphics(&self, index: usize) -> bool {
        self.slides.get(index).is_some_and(|slide| slide.fields.flag("hideBackgroundGraphics"))
    }

    pub fn hide_graphics(&mut self, index: usize, hidden: bool) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        slide.fields.set("hideBackgroundGraphics", &hidden)?;
        self.replace_slide(Grouping::Alone, index, Vec::new(), slide)
    }
}
