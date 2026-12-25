use super::frame::CellPlan;
use super::paint::{first_font, hex, in_points, Ink};
use crate::look::{BlockLook, Script, INK};
use crate::sheet::Sheet;
use office_paint::Color;

const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];

fn border(side: &str, width: i32, color: Color, line: &str) -> String {
    format!("border-{side}:{width}px {line} #{};", hex(color))
}

fn letters(look: &BlockLook, sheet: &Sheet, usual_bold: bool) -> String {
    let text = &look.text;
    let mut css = String::new();
    if text.family != sheet.text.family {
        css += &format!("font-family:'{}';", first_font(&text.family));
    }
    css += &format!("font-size:{}pt;", in_points(text.size));
    if text.color != INK {
        css += &format!("color:#{};", hex(text.color));
    }
    let faces = [(text.bold != usual_bold, if text.bold { "font-weight:bold;" } else { "font-weight:normal;" }), (text.italic, "font-style:italic;"), (text.underline, "text-decoration:underline;"), (look.caps, "text-transform:uppercase;")];
    css + &faces.iter().filter(|(on, _)| *on).map(|(_, rule)| *rule).collect::<String>()
}

pub(super) fn block(look: &BlockLook, sheet: &Sheet, usual_bold: bool) -> String {
    let edges = [look.before, look.right, look.after, look.left].map(in_points);
    let mut css = format!("margin:{}pt {}pt {}pt {}pt;line-height:{};", edges[0], edges[1], edges[2], edges[3], look.line);
    css += &letters(look, sheet, usual_bold);
    css += &format!("text-align:{};", look.align.name());
    if look.first != 0.0 {
        css += &format!("text-indent:{}pt;", in_points(look.first));
    }
    if let Some(fill) = look.fill {
        css += &format!("background:#{};", hex(fill));
    }
    if look.pad != (0.0, 0.0) {
        css += &format!("padding:{}pt {}pt;", in_points(look.pad.1), in_points(look.pad.0));
    }
    let Some(frame) = &look.border else { return css };
    let line = if frame.dashed { "dashed" } else { "solid" };
    css + &SIDES.iter().zip(frame.sides).filter(|(_, on)| *on).map(|(side, _)| border(side, frame.width, frame.color, line)).collect::<String>()
}

pub(super) fn cell(plan: &CellPlan) -> String {
    let mut css = format!("padding:{}px {}px;vertical-align:{};", plan.pad.1, plan.pad.0, plan.low);
    if let Some(fill) = plan.look.fill {
        css += &format!("background:#{};", hex(fill));
    }
    let lines = SIDES.iter().zip(plan.look.borders);
    css + &lines.filter_map(|(side, line)| line.map(|(width, color)| border(side, width, color, "solid"))).collect::<String>()
}

pub(super) fn ink(ink: &Ink) -> String {
    let mut css = String::new();
    if let Some(font) = &ink.font {
        css += &format!("font-family:'{font}';");
    }
    if let Some(size) = ink.size {
        css += &format!("font-size:{size}pt;");
    }
    if let Some(color) = ink.color {
        css += &format!("color:#{};", hex(color));
    }
    if let Some(wash) = ink.wash {
        css += &format!("background-color:#{};", hex(wash));
    }
    css
}

pub(super) fn tags(ink: &Ink) -> Vec<&'static str> {
    let script = match ink.script {
        Script::Raised => Some("sup"),
        Script::Lowered => Some("sub"),
        Script::Plain => None,
    };
    let known = [(ink.is_code, "code"), (ink.bold, "strong"), (ink.italic, "em"), (ink.underline, "u"), (ink.strike, "s")];
    known.iter().filter(|(on, _)| *on).map(|(_, tag)| *tag).chain(script).collect()
}
