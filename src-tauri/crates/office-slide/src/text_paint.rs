use crate::background::{paint_of, read_fill, Fill};
use crate::color::color;
use crate::element::Element;
use crate::image_paint::rounded;
use crate::layer::{cast, Layer, Shadow};
use crate::text::TextBody;
use office_paint::tiny_skia::{FillRule, Transform};
use office_paint::{Color, Fonts, Rect, Surface};

const TEXT_SHADOW: Shadow = Shadow { across: 0.0, down: 2.0, blur: 4.0, color: Color::BLACK.with_alpha(77) };
const GLOWS: [f32; 3] = [24.0, 14.0, 6.0];
const OUTLINE: f32 = 0.6;
const TURN_MARGIN: f32 = 40.0;
const HIGHLIGHT_PADDING: f32 = 2.0;
const SIDES: [(f32, f32); 8] = [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0), (-0.7, -0.7), (0.7, -0.7), (-0.7, 0.7), (0.7, 0.7)];

fn draw(surface: &mut Surface, fonts: &mut Fonts, at: (f32, f32), body: &TextBody) {
    fonts.draw(surface, &body.block, at.0 + body.x, at.1 + body.y);
    for marker in &body.markers {
        fonts.draw(surface, &marker.block, at.0 + marker.x, at.1 + marker.y);
    }
}

fn reach(body: &TextBody) -> Rect {
    let left = body.markers.iter().map(|marker| marker.x).fold(body.x, f32::min);
    Rect::new(left, body.y, body.x + body.block.width() - left, body.block.height())
}

pub fn paint_text(surface: &mut Surface, fonts: &mut Fonts, at: (f32, f32), element: &Element, body: &TextBody) {
    if body.text.is_empty() {
        return;
    }
    let Some(turn) = body.turn else { return paint_straight(surface, fonts, at, element, body) };
    let area = reach(body);
    let mut layer = Layer::exact(Rect::new(area.x - TURN_MARGIN, area.y - TURN_MARGIN, area.width + TURN_MARGIN * 2.0, area.height + TURN_MARGIN * 2.0), surface.scale());
    layer.draw(|surface, origin| paint_straight(surface, fonts, origin, element, body));
    layer.put(surface, at, turn.transform(at), 1.0);
}

fn paint_straight(surface: &mut Surface, fonts: &mut Fonts, at: (f32, f32), element: &Element, body: &TextBody) {
    let ink = |key: &str| element.fields.text(key).and_then(|text| color(&text));
    let glow = ink("textGlow").map(|color| GLOWS.map(|blur| Shadow { across: 0.0, down: 0.0, blur, color }));
    let shadows: Vec<Shadow> = glow.into_iter().flatten().chain(element.fields.flag("textShadow").then_some(TEXT_SHADOW)).collect();
    let gradient = element.fields.text("textGradient").and_then(|text| read_fill(&text));
    if !shadows.is_empty() {
        let letters = letters(surface, fonts, body);
        for shadow in shadows {
            cast(surface, at, letters.area, shadow, None, |surface, origin| letters.put(surface, origin, Transform::identity(), 1.0));
        }
    }
    for (spot, fill) in body.highlighted().filter(|_| gradient.is_none()) {
        surface.fill(Rect::new(at.0 + spot.x, at.1 + spot.y, spot.width, spot.height), fill);
    }
    if let Some(fill) = ink("highlight").filter(|_| gradient.is_none() && !body.are_highlighted) {
        for line in body.hard_lines() {
            surface.fill(Rect::new(at.0 + line.x - HIGHLIGHT_PADDING, at.1 + line.y, line.width + HIGHLIGHT_PADDING * 2.0, line.height), fill);
        }
    }
    if let Some(color) = ink("textOutline") {
        paint_outline(surface, fonts, at, body, color);
    }
    match gradient {
        Some(gradient) => paint_gradient(surface, fonts, at, body, &gradient),
        None => draw(surface, fonts, at, body),
    }
}

fn letters(surface: &Surface, fonts: &mut Fonts, body: &TextBody) -> Layer {
    let mut layer = Layer::exact(reach(body), surface.scale());
    layer.draw(|surface, origin| draw(surface, fonts, origin, body));
    layer
}

fn paint_gradient(surface: &mut Surface, fonts: &mut Fonts, at: (f32, f32), body: &TextBody, gradient: &Fill) {
    let letters = letters(surface, fonts, body);
    let mut colors = Layer::exact(reach(body), surface.scale());
    colors.draw(|surface, origin| {
        for line in body.hard_lines() {
            let (Some(shader), Some(path)) = (gradient.shader(line), rounded(line, 0.0)) else { continue };
            surface.paint_path(&path, Transform::from_translate(origin.0, origin.1), &paint_of(shader), FillRule::Winding);
        }
    });
    colors.keep_inside(&letters);
    colors.put(surface, at, Transform::identity(), 1.0);
    for marker in &body.markers {
        fonts.draw(surface, &marker.block, at.0 + marker.x, at.1 + marker.y);
    }
}

fn paint_outline(surface: &mut Surface, fonts: &mut Fonts, at: (f32, f32), body: &TextBody, color: Color) {
    let mut layer = letters(surface, fonts, body);
    layer.tint(color);
    for (across, down) in SIDES {
        layer.put(surface, (at.0 + across * OUTLINE, at.1 + down * OUTLINE), Transform::identity(), 1.0);
    }
}
