use office_paint::Color;

pub const CLEAR: Color = Color::BLACK.with_alpha(0);

const NAMED: [(&str, Color); 18] = [
    ("transparent", CLEAR),
    ("none", CLEAR),
    ("white", Color::WHITE),
    ("black", Color::BLACK),
    ("red", Color::rgb(255, 0, 0)),
    ("green", Color::rgb(0, 128, 0)),
    ("blue", Color::rgb(0, 0, 255)),
    ("yellow", Color::rgb(255, 255, 0)),
    ("orange", Color::rgb(255, 165, 0)),
    ("purple", Color::rgb(128, 0, 128)),
    ("pink", Color::rgb(255, 192, 203)),
    ("brown", Color::rgb(165, 42, 42)),
    ("gray", Color::rgb(128, 128, 128)),
    ("grey", Color::rgb(128, 128, 128)),
    ("silver", Color::rgb(192, 192, 192)),
    ("navy", Color::rgb(0, 0, 128)),
    ("teal", Color::rgb(0, 128, 128)),
    ("gold", Color::rgb(255, 215, 0)),
];

pub fn color(text: &str) -> Option<Color> {
    let text = text.trim();
    let named = || NAMED.iter().find(|(name, _)| name.eq_ignore_ascii_case(text)).map(|(_, color)| *color);
    Color::parse(text).or_else(|| short_with_alpha(text)).or_else(named)
}

fn short_with_alpha(text: &str) -> Option<Color> {
    let digits = text.strip_prefix('#').filter(|digits| digits.len() == 4 && digits.is_ascii())?;
    Color::parse(&format!("#{}", digits.chars().flat_map(|digit| [digit, digit]).collect::<String>()))
}

pub fn css(color: Color) -> String {
    if color.alpha == u8::MAX {
        return format!("#{:02X}{:02X}{:02X}", color.red, color.green, color.blue);
    }
    format!("rgba({}, {}, {}, {})", color.red, color.green, color.blue, (f32::from(color.alpha) / 255.0 * 1000.0).round() / 1000.0)
}

pub fn faded(color: Color, opacity: f32) -> Color {
    color.with_alpha((f32::from(color.alpha) * opacity.clamp(0.0, 1.0)).round() as u8)
}
