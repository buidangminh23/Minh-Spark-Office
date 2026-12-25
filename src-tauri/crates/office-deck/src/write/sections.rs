use super::page::Deck;
use crate::js::{Lookup, Object};
use crate::xml::escape_attribute;
use serde_json::Value;
use std::collections::BTreeSet;

pub const LIST: &str = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";
const DEFAULT: &str = "Phần mặc định";

pub struct Plan {
    pub name: String,
    pub guid: Option<String>,
    pub slides: Vec<usize>,
}

fn contiguous(wanted: &[Option<usize>]) -> Vec<Option<usize>> {
    let known: Vec<(usize, usize)> = wanted.iter().enumerate().filter_map(|(index, section)| Some((index, (*section)?))).collect();
    let mut chains: Vec<(usize, Option<usize>)> = Vec::with_capacity(known.len());
    let mut best = None;
    for (at, (_, section)) in known.iter().enumerate() {
        let mut chain = (1, None);
        for earlier in 0..at {
            if known[earlier].1 <= *section && chains[earlier].0 + 1 > chain.0 {
                chain = (chains[earlier].0 + 1, Some(earlier));
            }
        }
        chains.push(chain);
        if best.is_none_or(|best: usize| chain.0 > chains[best].0) {
            best = Some(at);
        }
    }
    let mut anchors = BTreeSet::new();
    while let Some(at) = best {
        anchors.insert(known[at].0);
        best = chains[at].1;
    }
    let mut current = None;
    wanted.iter().enumerate().map(|(index, section)| {
        current = if anchors.contains(&index) { *section } else { current };
        current
    }).collect()
}

fn used_order(deck: &Deck, sections: &[&Object]) -> Vec<usize> {
    let mut order = Vec::new();
    for slide in &deck.slides {
        let owner = slide.text("sectionId").and_then(|id| sections.iter().position(|section| section.text("id") == Some(id)));
        order.extend(owner.filter(|owner| !order.contains(owner)));
    }
    order
}

pub fn plan(deck: &Deck) -> Vec<Plan> {
    let sections: Vec<&Object> = deck.presentation.list("sections").iter().filter_map(Value::as_object).collect();
    if sections.is_empty() {
        return Vec::new();
    }
    let order = used_order(deck, &sections);
    let position = |section: usize| match order.iter().position(|used| *used == section) {
        Some(at) => (at as i64, 0),
        None => ((0..section).rev().find_map(|earlier| order.iter().position(|used| *used == earlier)).map_or(-1, |at| at as i64), 1),
    };
    let mut sorted: Vec<usize> = (0..sections.len()).collect();
    sorted.sort_by_key(|section| position(*section));
    let rank = |slide: &&Object| slide.text("sectionId").and_then(|id| sorted.iter().position(|section| sections[*section].text("id") == Some(id)));
    let wanted: Vec<Option<usize>> = deck.slides.iter().map(rank).collect();
    let placed = contiguous(&wanted);
    let held = |owner: Option<usize>| placed.iter().enumerate().filter(|(_, section)| **section == owner).map(|(index, _)| index).collect::<Vec<_>>();
    let leading = Plan { name: DEFAULT.to_owned(), guid: None, slides: held(None) };
    let named = sorted.iter().enumerate().map(|(rank, section)| Plan { name: sections[*section].text("name").unwrap_or_default().to_owned(), guid: None, slides: held(Some(rank)) });
    Some(leading).filter(|leading| !leading.slides.is_empty()).into_iter().chain(named).collect()
}

fn guid(index: usize, name: &str) -> String {
    const PRIME: u32 = 16_777_619;
    let mut hash = 2_166_136_261_u32 ^ index as u32;
    let mut hex = String::new();
    while hex.len() < 32 {
        for unit in format!("{name}#{index}#{}", hex.len()).encode_utf16() {
            hash = (hash ^ u32::from(unit)).wrapping_mul(PRIME);
        }
        hex += &format!("{hash:08X}");
    }
    format!("{{{}-{}-4{}-A{}-{}}}", &hex[..8], &hex[8..12], &hex[13..16], &hex[17..20], &hex[20..32])
}

pub fn extension(plans: &[Plan], slide_ids: &[u32]) -> String {
    if plans.is_empty() {
        return String::new();
    }
    let body: String = plans.iter().enumerate().map(|(index, plan)| {
        let slides: String = plan.slides.iter().map(|slide| format!("<p14:sldId id=\"{}\"/>", slide_ids[*slide])).collect();
        format!("<p14:section name=\"{}\" id=\"{}\"><p14:sldIdLst>{slides}</p14:sldIdLst></p14:section>", escape_attribute(&plan.name), plan.guid.clone().unwrap_or_else(|| guid(index, &plan.name)))
    }).collect();
    format!("<p:ext uri=\"{LIST}\"><p14:sectionLst xmlns:p14=\"http://schemas.microsoft.com/office/powerpoint/2010/main\">{body}</p14:sectionLst></p:ext>")
}

pub fn custom_shows(deck: &Deck, links: &[String]) -> String {
    let shows: String = deck.presentation.list("customShows").iter().enumerate().filter_map(|(id, show)| {
        let listed: String = show.list("slideIds").iter().filter_map(|slide| deck.position(slide.as_str())).map(|index| format!("<p:sld r:id=\"{}\"/>", links[index])).collect();
        (!listed.is_empty()).then(|| format!("<p:custShow name=\"{}\" id=\"{id}\"><p:sldLst>{listed}</p:sldLst></p:custShow>", escape_attribute(show.text("name").unwrap_or_default())))
    }).collect();
    if shows.is_empty() { shows } else { format!("<p:custShowLst>{shows}</p:custShowLst>") }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sections_stay_in_one_piece() {
        assert_eq!(contiguous(&[None, Some(0), Some(1), Some(0), Some(1)]), [None, Some(0), Some(1), Some(1), Some(1)]);
        let presentation = json!({"sections": [{"id": "b", "name": "B"}, {"id": "a", "name": "A & a"}], "slides": [{"id": "1"}, {"id": "2", "sectionId": "a"}, {"id": "3", "sectionId": "b"}]});
        let deck = Deck::new(presentation.as_object().expect("object"));
        let plans = plan(&deck);
        let shown: Vec<(&str, &[usize])> = plans.iter().map(|plan| (plan.name.as_str(), plan.slides.as_slice())).collect();
        assert_eq!(shown, [("Phần mặc định", &[0][..]), ("A & a", &[1][..]), ("B", &[2][..])]);
        assert!(extension(&plans, &[256, 257, 258]).contains("name=\"A &amp; a\""));
    }
}
