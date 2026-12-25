use super::menus::{SIZES, STEP_ALIGNS};
use super::Deck;
use crate::app::App;
use crate::Act;
use office_paint::Color;
use office_slide::{Bullet, Element, ElementChange, ElementId, LineStyle, SlideError, TextAlign, TextChange, TextLook, VerticalAlign};

const HUNDRED: f64 = 100.0;
const RAISED: f64 = 30.0;
const LOWERED: f64 = -25.0;
const DEEPEST_INDENT: u32 = 8;
const FULL_TURN: f64 = 360.0;

pub(super) fn next_size(size: f64, up: bool) -> f64 {
    let mut sizes = SIZES.iter().filter_map(|size| size.parse::<f64>().ok());
    if up { sizes.find(|known| *known > size + 0.5) } else { sizes.rfind(|known| *known < size - 0.5) }.unwrap_or(size)
}

fn listed(value: &str, first: &Element) -> TextChange {
    match value {
        "" => switched(first, Bullet::Disc),
        "none" => TextChange::Bullets(None),
        _ => TextChange::Bullets(Some(Bullet::read(Some(value)))),
    }
}

fn switched(first: &Element, bullet: Bullet) -> TextChange {
    TextChange::Bullets((first.bullet().is_none_or(|had| (had == Bullet::Number) != (bullet == Bullet::Number))).then_some(bullet))
}

fn text_change(act: Act, value: &str, (first, look): (&Element, &TextLook)) -> Option<TextChange> {
    let (style, indent) = (&look.style, look.indent);
    let raised = |raise: f64| TextChange::Raise(if look.raise * raise as f32 > 0.0 { 0.0 } else { raise });
    Some(match act {
        Act::Bold => TextChange::Bold(!style.bold),
        Act::Italic => TextChange::Italic(!style.italic),
        Act::Underline => TextChange::Underline(!style.underline),
        Act::Strike => TextChange::Strike(!style.strike),
        Act::Ink => TextChange::Color(Color::parse(value)?),
        Act::Highlight => TextChange::Highlight(Color::parse(value)),
        Act::Font => TextChange::Font(value.to_owned()),
        Act::Size => TextChange::Size(value.parse().ok()?),
        Act::Bigger => TextChange::Size(next_size(f64::from(style.size), true)),
        Act::Smaller => TextChange::Size(next_size(f64::from(style.size), false)),
        Act::Left | Act::Center | Act::Right | Act::Justify => TextChange::Align(STEP_ALIGNS.iter().find(|(known, _)| *known == act).map_or(TextAlign::Left, |(_, align)| *align)),
        Act::Top => TextChange::Vertical(VerticalAlign::Top),
        Act::Middle => TextChange::Vertical(VerticalAlign::Middle),
        Act::Bottom => TextChange::Vertical(VerticalAlign::Bottom),
        Act::LineHeight => TextChange::LineHeight(value.parse().ok()?),
        Act::Bullets => listed(value, first),
        Act::Numbers => switched(first, Bullet::Number),
        Act::Superscript => raised(RAISED),
        Act::Subscript => raised(LOWERED),
        Act::ClearFormat => TextChange::Clear,
        Act::Indent => TextChange::Indent((indent + 1).min(DEEPEST_INDENT)),
        Act::Outdent => TextChange::Indent(indent.saturating_sub(1)),
        _ => return None,
    })
}

fn object_change(act: Act, value: &str, first: &Element) -> Option<ElementChange> {
    Some(match act {
        Act::Fill => ElementChange::Fill(Color::parse(value)),
        Act::Outline => ElementChange::Outline(Color::parse(value)),
        Act::OutlineWidth => ElementChange::OutlineWidth(value.parse().ok()?),
        Act::OutlineStyle => ElementChange::OutlineStyle(match value {
            "dashed" => LineStyle::Dashed,
            "dotted" => LineStyle::Dotted,
            _ => LineStyle::Solid,
        }),
        Act::Opacity => ElementChange::Opacity(value.parse::<f64>().ok()? / HUNDRED),
        Act::Rotation => ElementChange::Rotation(value.parse().ok()?),
        Act::TurnBy => ElementChange::Rotation((first.rotation() + value.parse::<f64>().ok()?).rem_euclid(FULL_TURN)),
        Act::FlipAcross => ElementChange::FlipHorizontal,
        Act::FlipDown => ElementChange::FlipVertical,
        Act::Radius => ElementChange::CornerRadius(value.parse().ok()?),
        Act::Shadow => ElementChange::Shadow(!first.has_shadow()),
        _ => return None,
    })
}

impl App {
    fn has_picked(&self) -> bool {
        let picked = self.with_deck(|deck| !deck.view.selection().is_empty()).unwrap_or_default();
        if !picked {
            self.tell("Chọn một đối tượng trên trang chiếu trước.");
        }
        picked
    }

    pub(super) fn on_picked(&self, work: impl FnOnce(&mut Deck, usize, &[ElementId]) -> Result<(), SlideError>) {
        if self.has_picked() {
            self.change_deck(|deck, _| {
                let (slide, ids) = (deck.view.slide(), deck.picked_ids());
                work(deck, slide, &ids)
            });
        }
    }

    pub(super) fn change_picked(&self, change: &ElementChange) {
        self.on_picked(|deck, slide, ids| deck.document.change(slide, ids, change));
    }

    pub(super) fn change_words(&self, change: &TextChange) {
        self.on_picked(|deck, _, _| deck.view.format_text(&mut deck.document, change));
    }

    pub(super) fn format_act(&self, act: Act, value: &str) -> bool {
        let first = self.with_deck(|deck| deck.picked().into_iter().next().map(|first| (deck.view.text_look(&first), first)));
        let Some(Some((look, first))) = first else {
            return self.is_format(act) && !self.has_picked();
        };
        if self.table_cell_act(act, value) {
            return true;
        }
        if let Some(change) = text_change(act, value, (&first, &look)) {
            self.change_words(&change);
        } else if let Some(change) = object_change(act, value, &first) {
            self.change_picked(&change);
        } else {
            return self.is_format(act);
        }
        true
    }

    fn is_format(&self, act: Act) -> bool {
        use Act::*;
        matches!(
            act,
            Bold | Italic | Underline | Strike | Ink | Highlight | Font | Size | Bigger | Smaller | Left | Center | Right | Justify | Top | Middle | Bottom | LineHeight | Bullets | Numbers | Indent | Outdent | Superscript | Subscript | ClearFormat | Fill | Outline | OutlineWidth
                | OutlineStyle | Opacity | Rotation | TurnBy | FlipAcross | FlipDown | Radius | Shadow
        )
    }
}
