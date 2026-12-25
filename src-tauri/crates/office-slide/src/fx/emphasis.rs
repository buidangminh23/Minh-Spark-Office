use super::entrances::Space;
use super::frame::{frame, Ease, Frame, Marks, Plan};

fn toned(hue: f32, saturate: f32, brightness: f32, gray: f32) -> Plan {
    Plan::new(Ease::BOTH, [frame(), frame().tone(hue, saturate, brightness, gray)]).staying()
}

fn pulse(peak: Frame) -> Plan {
    Plan::new(Ease::BOTH, [frame(), peak.at(0.5), frame()])
}

fn lasting(marks: Marks, ease: Ease) -> Plan {
    Plan::new(ease, [frame(), frame().marks(marks)]).staying()
}

fn recolored(kind: &str) -> Option<Plan> {
    Some(match kind {
        "fill-color" => toned(140.0, 1.2, 1.0, 0.0),
        "font-color" => toned(200.0, 1.5, 1.0, 0.0),
        "brush-color" => toned(90.0, 1.3, 1.0, 0.0),
        "object-color" => toned(260.0, 1.2, 1.0, 0.0),
        "complementary-color" => toned(180.0, 1.0, 1.0, 0.0),
        "complementary-color-2" => toned(120.0, 1.0, 1.0, 0.0),
        "contrasting-color" => toned(60.0, 1.8, 1.05, 0.0),
        "darken" => toned(0.0, 1.0, 0.6, 0.0),
        "lighten" => toned(0.0, 1.0, 1.45, 0.0),
        "desaturate" => toned(0.0, 1.0, 1.0, 1.0),
        "line-color" => lasting(Marks { outline: 1.0, ..Marks::default() }, Ease::Linear),
        "underline" => lasting(Marks { underline: 1.0, ..Marks::default() }, Ease::Linear),
        "bold-reveal" => lasting(Marks { bold: 0.7, ..Marks::default() }, Ease::BOTH),
        _ => return None,
    })
}

pub fn emphasis(kind: &str, direction: &str, space: &Space) -> Option<Plan> {
    let blink = |fade: f32, at: f32| frame().fade(fade).at(at).ease(Ease::Hold);
    Some(match kind {
        "transparency" => Plan::new(Ease::BOTH, [frame(), frame().fade(0.45)]).staying(),
        "grow-shrink" => Plan::new(Ease::SMOOTH, [frame(), frame().grow(1.5, 1.5)]).staying(),
        "spin" => Plan::new(Ease::SMOOTH, [frame(), frame().spin(if direction == "left" { -360.0 } else { 360.0 })]),
        "pulse" => pulse(frame().grow(1.1, 1.1).fade(0.75)),
        "color-pulse" => pulse(frame().tone(160.0, 1.4, 1.15, 0.0)),
        "grow-with-color" => pulse(frame().grow(1.35, 1.35).tone(140.0, 1.3, 1.0, 0.0)),
        "bold-flash" => pulse(frame().grow(1.04, 1.04).marks(Marks { bold: 0.9, ..Marks::default() })),
        "shimmer" => {
            let lit = |across: f32, down: f32, light: f32, at: f32| frame().grow(across, down).tone(0.0, 1.0, light, 0.0).at(at);
            Plan::new(Ease::BOTH, [frame(), lit(1.12, 0.94, 1.35, 0.25), lit(0.94, 1.08, 1.0, 0.5), lit(1.08, 0.97, 1.25, 0.75), frame()])
        }
        "teeter" => Plan::new(Ease::BOTH, [frame(), frame().spin(-6.0).at(0.2), frame().spin(6.0).at(0.4), frame().spin(-4.0).at(0.6), frame().spin(4.0).at(0.8), frame()]),
        "blink" => Plan::new(Ease::Linear, [blink(1.0, 0.0), blink(0.0, 0.25), blink(1.0, 0.5), blink(0.0, 0.75), frame()]),
        "wave" => {
            let lift = (space.place.height * 0.18).max(8.0);
            let sway = |part: f32, spin: f32, at: f32| frame().shift(0.0, lift * part).spin(spin).at(at);
            Plan::new(Ease::BOTH, [frame(), sway(-1.0, -4.0, 0.25), sway(0.6, 4.0, 0.5), sway(-0.4, -2.0, 0.75), frame()])
        }
        _ => return recolored(kind),
    })
}
