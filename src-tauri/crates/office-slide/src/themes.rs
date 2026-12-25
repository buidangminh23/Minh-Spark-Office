use crate::fields::Fields;
use crate::theme_table::THEMES;
use office_paint::Color;

const DARK_LIMIT: f32 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Theme {
    pub id: &'static str,
    pub name: &'static str,
    pub primary: &'static str,
    pub secondary: &'static str,
    pub accent: &'static str,
    pub background: &'static str,
    pub card: &'static str,
    pub title: &'static str,
    pub text: &'static str,
    pub title_font: &'static str,
    pub body_font: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    pub primary: String,
    pub secondary: String,
    pub accent: String,
    pub background: String,
    pub card: String,
    pub title: String,
    pub text: String,
    pub title_font: String,
    pub body_font: String,
}

pub fn themes() -> &'static [Theme] {
    &THEMES
}

pub fn theme(id: Option<&str>) -> &'static Theme {
    THEMES.iter().find(|theme| Some(theme.id) == id).unwrap_or(&THEMES[0])
}

pub(crate) fn is_dark(color: &str) -> bool {
    let hex = color.trim();
    let Some(color) = Color::parse(hex).filter(|_| hex.starts_with('#') && hex.len() == 7) else { return false };
    (0.299 * f32::from(color.red) + 0.587 * f32::from(color.green) + 0.114 * f32::from(color.blue)) / 255.0 < DARK_LIMIT
}

impl From<&Theme> for Look {
    fn from(theme: &Theme) -> Self {
        Self {
            primary: theme.primary.into(),
            secondary: theme.secondary.into(),
            accent: theme.accent.into(),
            background: theme.background.into(),
            card: theme.card.into(),
            title: theme.title.into(),
            text: theme.text.into(),
            title_font: theme.title_font.into(),
            body_font: theme.body_font.into(),
        }
    }
}

impl Look {
    fn colors(&self) -> [&str; 7] {
        [&self.primary, &self.secondary, &self.accent, &self.background, &self.card, &self.title, &self.text]
    }

    pub fn recolored(&self, other: &Self, color: &str) -> Option<String> {
        let wanted = color.trim().to_lowercase();
        let role = self.colors().iter().position(|own| own.trim().to_lowercase() == wanted)?;
        Some(other.colors()[role].to_owned())
    }

    fn vary(&mut self, variant: u32) {
        match variant {
            1 => std::mem::swap(&mut self.primary, &mut self.secondary),
            2 if is_dark(&self.background) => self.shade(["#FFFFFF", "#F1F5F9", "#0F172A", "#475569"]),
            2 => self.shade(["#0F172A", "#1E293B", "#F8FAFC", "#CBD5E1"]),
            3 => {
                std::mem::swap(&mut self.primary, &mut self.accent);
                self.card = if is_dark(&self.background) { "#1E293B" } else { "#FFF7ED" }.into();
            }
            _ => {}
        }
    }

    fn shade(&mut self, [background, card, title, text]: [&str; 4]) {
        self.background = background.into();
        self.card = card.into();
        self.title = title.into();
        self.text = text.into();
    }

    pub fn of(deck: &Fields) -> Self {
        let mut look = Self::from(theme(deck.text("themeId").as_deref()));
        let Some(overrides) = deck.get::<Fields>("themeOverrides") else { return look };
        look.vary(overrides.number("variant").unwrap_or(0.0) as u32);
        let replace = |own: &mut String, group: &Option<Fields>, key: &str| {
            if let Some(value) = group.as_ref().and_then(|group| group.text(key)) {
                *own = value;
            }
        };
        let (colors, fonts) = (overrides.get::<Fields>("colors"), overrides.get::<Fields>("fonts"));
        replace(&mut look.primary, &colors, "primaryColor");
        replace(&mut look.secondary, &colors, "secondaryColor");
        replace(&mut look.accent, &colors, "accentColor");
        replace(&mut look.background, &colors, "backgroundColor");
        replace(&mut look.card, &colors, "cardBackground");
        replace(&mut look.title, &colors, "titleColor");
        replace(&mut look.text, &colors, "textColor");
        replace(&mut look.title_font, &fonts, "titleFont");
        replace(&mut look.body_font, &fonts, "bodyFont");
        look
    }
}
