use super::env::Env;
use super::frame::Frame;
use super::placeholder::Slot;
use super::text::{is_slide_number, sole_date};
use super::tree::shape_properties;
use crate::js::{self, Fields, Lookup, Object};
use crate::xml::Node;
use serde_json::Value;

const WATERMARK: &str = "MinhWatermark";
const PERCENT: f64 = 100_000.0;
const PICTURE_OPACITY: f64 = 0.3;
const BAND: f64 = 0.88;
const DATE_EDGE: f64 = 0.4;
const NUMBER_EDGE: f64 = 0.6;
const PAINTS: [&str; 4] = ["a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill"];
const FLAGS: [(&str, &str); 3] = [("dt", "showDate"), ("ftr", "showFooter"), ("sldNum", "showSlideNumber")];

pub fn is_watermark(node: &Node) -> bool {
    matches!(node.name.as_str(), "p:sp" | "p:pic") && shape_properties(node).and_then(|properties| properties.attr("name")).is_some_and(|name| name.starts_with(WATERMARK))
}

pub fn watermark(node: &Node, env: &Env) -> Option<Object> {
    let mut mark = Object::new();
    mark.put("enabled", true);
    let rotation = node.path(&["p:spPr", "a:xfrm"]).and_then(|frame| frame.attr("rot")).and_then(js::to_number).unwrap_or(0.0) / 60_000.0;
    mark.put("layout", if (rotation % 360.0).abs() > 1.0 { "diagonal" } else { "horizontal" });
    if node.name == "p:pic" {
        let blip = node.path(&["p:blipFill", "a:blip"])?;
        mark.put("kind", "image");
        mark.put("text", "");
        mark.put("image", env.picture(blip.attr("r:embed"))?);
        let amount = blip.child("a:alphaModFix").and_then(|alpha| alpha.attr("amt")).and_then(js::to_number);
        mark.put_number("opacity", amount.map_or(PICTURE_OPACITY, |amount| amount / PERCENT));
        return Some(mark);
    }
    let text = node.joined("a:t");
    if text.trim().is_empty() {
        return None;
    }
    mark.put("kind", "text");
    mark.put("text", text);
    let run = node.first("a:rPr");
    let color = run.and_then(|run| run.first("a:srgbClr"));
    mark.put_some("color", color.and_then(|color| color.attr("val")).map(|value| format!("#{value}")));
    mark.put_some("font", run.and_then(|run| run.child("a:latin")?.attr("typeface")));
    mark.put_some("size", run.and_then(|run| js::to_number(run.attr("sz")?)).filter(|size| *size != 0.0).map(|size| js::number(size / 100.0)));
    let alpha = color.and_then(|color| color.child("a:alpha")?.attr("val")).and_then(js::to_number);
    mark.put_some("opacity", alpha.map(|alpha| js::number(alpha / PERCENT)));
    Some(mark)
}

pub fn take(tree: &mut Node, env: &Env, animated: &[String]) -> Option<Object> {
    let mut settings = Object::new();
    let mut taken = Vec::new();
    for (index, shape) in tree.children.iter().enumerate().filter(|(_, node)| node.name == "p:sp") {
        if let Some(found) = footer_of(shape, env, animated, &settings) {
            settings.extend(found);
            taken.push(index);
        }
    }
    if taken.is_empty() {
        return None;
    }
    for index in taken.into_iter().rev() {
        tree.children.remove(index);
    }
    for (_, flag) in FLAGS {
        settings.entry(flag).or_insert(Value::Bool(false));
    }
    Some(settings)
}

fn is_plain(shape: &Node) -> bool {
    let properties = shape.child("p:spPr");
    let painted = |node: Option<&Node>| node.is_some_and(|node| PAINTS.iter().any(|name| node.child(name).is_some()));
    let hidden = shape_properties(shape).is_some_and(|node| node.is_on("hidden"));
    let linked = shape.first("a:hlinkClick").is_some();
    !(hidden || linked || shape.child("p:style").is_some() || painted(properties) || painted(properties.and_then(|node| node.child("a:ln"))))
}

fn footer_of(shape: &Node, env: &Env, animated: &[String], found: &Object) -> Option<Object> {
    let slot = Slot::read(shape, "p:nvSpPr")?;
    let (_, flag) = FLAGS.iter().find(|(kind, _)| *kind == slot.kind)?;
    let body = shape.child("p:txBody")?;
    let is_animated = shape_properties(shape).and_then(|node| node.attr("id")).is_some_and(|id| animated.iter().any(|item| item == id));
    if found.flag(flag) || is_animated || !is_plain(shape) || body.named("a:p").count() > 1 {
        return None;
    }
    let frame = Frame::read(shape.path(&["p:spPr", "a:xfrm"])).or_else(|| env.inherited_frame(&slot))?;
    let [width, height] = env.shared.slide;
    if frame.rotation != 0.0 || (frame.y + frame.cy / 2.0) / height < BAND {
        return None;
    }
    let center = (frame.x + frame.cx / 2.0) / width;
    let text = body.joined("a:t");
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut settings = Object::new();
    settings.put(flag, true);
    let field = body.first("a:fld");
    match *flag {
        "showDate" if center <= DATE_EDGE => put_date(&mut settings, body, text)?,
        "showSlideNumber" if center >= NUMBER_EDGE && field.is_some_and(is_slide_number) && is_number_text(text) => {}
        "showFooter" if field.is_none() => settings.put("footerText", text),
        _ => return None,
    }
    Some(settings)
}

fn put_date(settings: &mut Object, body: &Node, text: &str) -> Option<()> {
    match sole_date(body) {
        Some(format) => {
            settings.put("dateMode", "auto");
            settings.put("dateFormat", format);
        }
        None if body.first("a:fld").and_then(|field| field.attr("type")).is_some() => return None,
        None => {
            settings.put("dateMode", "fixed");
            settings.put("fixedDate", text);
        }
    }
    Some(())
}

fn is_number_text(text: &str) -> bool {
    let number = text.strip_prefix("Trang").map_or(text, str::trim_start);
    number == "‹#›" || (!number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
}

pub fn share(slides: &mut [Object], found: Vec<Option<Object>>, notes: Object) -> Option<Object> {
    let notes_only = || (!notes.is_empty()).then(|| notes.clone());
    let mut counts: Vec<(&Object, usize)> = Vec::new();
    for settings in found.iter().flatten() {
        match counts.iter_mut().find(|(known, _)| *known == settings) {
            Some((_, count)) => *count += 1,
            None => counts.push((settings, 1)),
        }
    }
    let Some((shared, count)) = counts.into_iter().rev().max_by_key(|(_, count)| *count) else { return notes_only() };
    let hide_on_title = found[0].is_none() && slides.len() > 1 && slides[0].text("layout") == Some("title");
    let absent = found.iter().filter(|settings| settings.is_none()).count() - usize::from(hide_on_title);
    let keep_own = absent >= count && absent > 0;
    let mut result = shared.clone();
    for (index, (slide, settings)) in slides.iter_mut().zip(&found).enumerate() {
        if keep_own {
            slide.put_some("headerFooter", settings.clone());
        } else if settings.as_ref() != Some(shared) && !(index == 0 && hide_on_title) {
            slide.put("headerFooter", settings.clone().unwrap_or_else(hidden));
        }
    }
    if keep_own {
        return notes_only();
    }
    result.put_flag("hideOnTitle", hide_on_title);
    result.extend(notes);
    Some(result)
}

fn hidden() -> Object {
    FLAGS.iter().map(|(_, flag)| ((*flag).to_owned(), Value::Bool(false))).collect()
}
