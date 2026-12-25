use super::env::Env;
use super::tree::shape_properties;
use crate::js::{Fields, Object};
use crate::links::safe_url;
use crate::xml::Node;

const JUMPS: [(&str, &str); 5] = [("nextslide", "next"), ("previousslide", "prev"), ("firstslide", "first"), ("lastslide", "last"), ("endshow", "end")];

pub fn read(node: &Node, env: &Env) -> Option<Object> {
    let properties = shape_properties(node)?;
    ["a:hlinkClick", "a:hlinkHover"].into_iter().find_map(|name| {
        let click = properties.child(name)?;
        let mut link = target(click, env)?;
        link.put_some("tooltip", click.attr("tooltip").filter(|text| !text.is_empty()));
        if name == "a:hlinkHover" {
            link.put("trigger", "hover");
        }
        Some(link)
    })
}

fn jump(action: &str) -> Option<&'static str> {
    let action = action.to_ascii_lowercase();
    let (_, name) = action.split_once("jump=")?;
    let name = name.split(|character: char| !character.is_alphanumeric()).next()?;
    JUMPS.iter().find(|(key, _)| *key == name).map(|(_, kind)| *kind)
}

fn target(click: &Node, env: &Env) -> Option<Object> {
    let mut link = Object::new();
    if let Some(kind) = click.attr("action").and_then(jump) {
        link.put("kind", kind);
        return Some(link);
    }
    let relation = env.rels.get(click.attr("r:id")?)?;
    if relation.kind.ends_with("/slide") {
        link.put("slideId", env.shared.slide_ids.get(&relation.target)?.as_str());
        link.put("kind", "slide");
        return Some(link);
    }
    let url = safe_url(&relation.target).filter(|_| relation.kind.ends_with("/hyperlink"))?;
    let email = url.get(..7).is_some_and(|scheme| scheme.eq_ignore_ascii_case("mailto:"));
    link.put("kind", if email { "email" } else { "url" });
    link.put("url", url);
    Some(link)
}
