use crate::js::{Lookup, Object};
use crate::write::source_number;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const ID_FIELDS: [&str; 2] = ["id", "groupId"];
const SLIDE_SKIPPED: [&str; 3] = ["id", "sectionId", "comments"];
const FRAME: [&str; 4] = ["aspectRatio", "themeId", "headerFooter", "watermark"];
const PRECISION: f64 = 1_000_000.0;
const NEAR: f64 = 0.02;

type Names = BTreeMap<String, String>;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Kept(usize),
    Built(Option<usize>),
}

pub fn slides_of(presentation: &Object) -> Vec<&Object> {
    presentation.list("slides").iter().filter_map(Value::as_object).collect()
}

fn sorted(fields: &Object) -> Vec<(&String, &Value)> {
    let mut fields: Vec<_> = fields.iter().filter(|(_, value)| !value.is_null()).collect();
    fields.sort_by_key(|(name, _)| *name);
    fields
}

fn collect(value: &Value, names: &mut Names) {
    match value {
        Value::Array(items) => items.iter().for_each(|item| collect(item, names)),
        Value::Object(fields) => for (name, value) in sorted(fields) {
            if let Some(id) = value.as_str().filter(|_| ID_FIELDS.contains(&name.as_str())) {
                let next = format!("\u{1}{}", names.len());
                names.entry(id.to_owned()).or_insert(next);
            }
            collect(value, names);
        },
        _ => {}
    }
}

fn plain(value: &Value, names: &Names) -> Value {
    match value {
        Value::Array(items) => items.iter().map(|item| plain(item, names)).collect(),
        Value::Object(fields) => Value::Object(sorted(fields).into_iter().map(|(name, value)| (name.clone(), plain(value, names))).collect::<Map<_, _>>()),
        Value::String(text) => match source_number(text) {
            Some(number) => format!("\u{1}slide {number}").into(),
            None => names.get(text).unwrap_or(text).as_str().into(),
        },
        Value::Number(number) => number.as_f64().map_or(Value::Null, |number| json!((number * PRECISION).round() as i64)),
        other => other.clone(),
    }
}

fn signature(slide: &Object) -> Value {
    let mut slide = slide.clone();
    slide.retain(|name, _| !SLIDE_SKIPPED.contains(&name.as_str()));
    let slide = Value::Object(slide);
    let mut names = Names::new();
    collect(&slide, &mut names);
    plain(&slide, &names)
}

pub fn same_frame(before: &Object, after: &Object) -> bool {
    let frame = |presentation: &Object| FRAME.map(|name| presentation.get(name).map(|value| plain(value, &Names::new())));
    frame(before) == frame(after)
}

pub fn same_order(before: &Object, after: &Object) -> bool {
    let facts = |presentation: &Object| {
        let slides = slides_of(presentation);
        let mut names = Names::new();
        let lists = json!([presentation.get("sections"), presentation.get("customShows")]);
        collect(&lists, &mut names);
        let owners: Vec<Option<&String>> = slides.iter().map(|slide| names.get(slide.text("sectionId")?)).collect();
        json!([plain(&lists, &names), owners])
    };
    facts(before) == facts(after)
}

pub fn plan(before: &[&Object], after: &[&Object]) -> Vec<Step> {
    let [known, wanted] = [before, after].map(|slides| slides.iter().map(|slide| signature(slide)).collect::<Vec<_>>());
    let mut free = vec![true; before.len()];
    let origins: Vec<Option<usize>> = after.iter().map(|slide| source_number(slide.text("id")?)?.checked_sub(1).filter(|index| *index < before.len())).collect();
    let mut steps: Vec<Step> = origins.iter().zip(&wanted).enumerate().map(|(index, (origin, wanted))| {
        let candidates = origin.iter().copied().chain((index < before.len()).then_some(index)).chain(0..before.len());
        let found = candidates.into_iter().find(|candidate| free[*candidate] && known[*candidate] == *wanted);
        found.map_or(Step::Built(None), |found| {
            free[found] = false;
            Step::Kept(found)
        })
    }).collect();
    for (step, origin) in steps.iter_mut().zip(origins) {
        if let (Step::Built(replaced), Some(origin)) = (step, origin.filter(|origin| free[*origin])) {
            free[origin] = false;
            *replaced = Some(origin);
        }
    }
    steps
}

fn near(left: Option<&Object>, right: Option<&Object>) -> bool {
    let gap = |axis: &str| Some((left?.float(axis)? - right?.float(axis)?).abs());
    match (left, right) {
        (None, None) => true,
        _ => ["x", "y"].iter().all(|axis| gap(axis).is_some_and(|gap| gap <= NEAR)),
    }
}

fn entry(item: &Object) -> [Option<Value>; 4] {
    ["author", "text", "createdAt", "resolved"].map(|name| item.get(name).filter(|value| **value != Value::Bool(false)).map(|value| plain(value, &Names::new())))
}

pub fn same_comments(before: &Object, after: &Object) -> bool {
    let list = |slide: &'_ Object| -> Vec<Object> { slide.list("comments").iter().filter_map(Value::as_object).cloned().collect() };
    let replies = |comment: &Object| -> Vec<_> { comment.list("replies").iter().filter_map(Value::as_object).map(entry).collect() };
    let (before, after) = (list(before), list(after));
    before.len() == after.len() && before.iter().zip(&after).all(|(left, right)| entry(left) == entry(right) && replies(left) == replies(right) && near(left.part("position"), right.part("position")))
}

pub fn chart_facts(element: &Object) -> Value {
    let fields: Map<String, Value> = element.iter().filter(|(name, _)| name.starts_with("chart")).map(|(name, value)| (name.clone(), value.clone())).collect();
    plain(&Value::Object(fields), &Names::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deck(value: Value) -> Object {
        value.as_object().expect("object").clone()
    }

    #[test]
    fn slides_match_whatever_their_ids_are() {
        let before = deck(json!({"slides": [
            {"id": "imported-slide-1-10", "elements": [{"id": "el-10-0", "x": 1.0, "link": {"slideId": "imported-slide-2-10"}}]},
            {"id": "imported-slide-2-10", "elements": [{"id": "el-10-1", "text": "B"}]}
        ]}));
        let after = deck(json!({"slides": [
            {"id": "new", "elements": [{"id": "n", "text": "mới"}]},
            {"id": "imported-slide-2-99", "elements": [{"id": "el-99-7", "text": "đổi"}]},
            {"id": "imported-slide-1-99", "elements": [{"id": "el-99-3", "x": 1, "link": {"slideId": "imported-slide-2-99"}}]}
        ]}));
        assert_eq!(plan(&slides_of(&before), &slides_of(&after)), [Step::Built(None), Step::Built(Some(1)), Step::Kept(0)]);
        assert!(same_frame(&before, &after));
    }
}
