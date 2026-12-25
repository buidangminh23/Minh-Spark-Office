use super::compare::{chart_facts, slides_of, Step};
use super::edit::{each_tag, tag_name, value, value_range};
use super::merge::Merge;
use crate::error::DeckError;
use crate::js::{Lookup, Object};
use crate::package::Package;
use crate::rels::{rels_path, Rels};
use crate::theme::{default_map, Names, Theme};
use crate::write::Built;
use crate::xml::Node;
use serde_json::Value;

struct Colors {
    theme: Theme,
    map: Names,
}

fn charts(slide: &Object) -> impl Iterator<Item = (&Object, u32)> {
    let id = |element: &Object| element.float("sourceShapeId").map(|id| id as u32);
    slide.list("elements").iter().filter_map(Value::as_object).filter(|element| element.text("type") == Some("chart")).filter_map(move |element| Some((element, id(element)?)))
}

fn chart_link(package: &Package, slide: &str, shape: u32) -> Result<Option<String>, DeckError> {
    let Some(root) = package.xml(slide)? else { return Ok(None) };
    let shape = shape.to_string();
    let is_frame = |frame: &&Node| frame.path(&["p:nvGraphicFramePr", "p:cNvPr"]).and_then(|node| node.attr("id")) == Some(shape.as_str());
    let frame = root.descendants("p:graphicFrame").into_iter().find(is_frame);
    Ok(frame.and_then(|frame| frame.first("c:chart")?.attr("r:id")).map(str::to_owned))
}

impl Colors {
    fn of(package: &Package, slide: &str) -> Result<Self, DeckError> {
        let next = |part: Option<String>, kind: &str| -> Result<Option<String>, DeckError> {
            let Some(part) = part else { return Ok(None) };
            Ok(Rels::read(package, &part)?.by_kind(kind).map(str::to_owned))
        };
        let master = next(next(Some(slide.to_owned()), "/slideLayout")?, "/slideMaster")?;
        let root = master.as_ref().map_or(Ok(None), |path| package.xml(path))?;
        let map = root.as_ref().and_then(|root| root.first("p:clrMap")).map_or_else(default_map, |map| map.attrs.iter().cloned().collect());
        let theme = next(master, "/theme")?.map_or(Ok(None), |path| package.xml(&path))?;
        Ok(Self { theme: Theme::read(theme.as_ref()), map })
    }

    fn fixed(&self, xml: &str) -> String {
        let mut open = Vec::new();
        each_tag(xml, |tag| {
            if tag_name(tag) != "a:schemeClr" {
                return None;
            }
            if tag.starts_with("</") {
                return open.pop().filter(|changed| *changed).map(|_| "</a:srgbClr>".to_owned());
            }
            let slot = value(tag, "val").unwrap_or_default();
            let color = self.theme.colors.get(self.map.get(slot).map_or(slot, String::as_str));
            if !tag.ends_with("/>") {
                open.push(color.is_some());
            }
            let mut changed = tag.to_owned();
            changed.replace_range(value_range(tag, "val")?, color?);
            Some(changed.replacen("a:schemeClr", "a:srgbClr", 1))
        })
    }
}

impl Merge<'_> {
    fn chart_origin(&self, element: &Object, shape: u32, near: Option<usize>) -> Option<usize> {
        let facts = chart_facts(element);
        let before = slides_of(self.before);
        let holds = |index: &usize| !self.steps.contains(&Step::Kept(*index)) && charts(before[*index]).any(|(known, id)| id == shape && chart_facts(known) == facts);
        near.into_iter().chain(0..before.len()).find(holds)
    }

    pub fn keep_charts(&mut self, built: &Built) -> Result<(), DeckError> {
        let mut used = Vec::new();
        for (index, slide) in slides_of(self.after).into_iter().enumerate() {
            let Step::Built(near) = self.steps[index] else { continue };
            for (element, shape) in charts(slide) {
                let mark = element.text("id").and_then(|id| built.marks[index].get(id));
                let origin = self.chart_origin(element, shape, near).filter(|origin| !used.contains(&(*origin, shape)));
                if let Some((origin, mark)) = origin.zip(mark) {
                    used.push((origin, shape));
                    self.keep_chart(index, *mark, (origin, shape))?;
                }
            }
        }
        Ok(())
    }

    fn keep_chart(&mut self, index: usize, mark: u32, (origin, shape): (usize, u32)) -> Result<(), DeckError> {
        let (from, to) = (self.entries[origin].path.clone(), self.paths[index].clone());
        let known = chart_link(&self.base, &from, shape)?;
        let link = chart_link(&self.output, &to, mark)?;
        let chart = known.and_then(|id| Rels::read(&self.base, &from).ok()?.part(&id).map(str::to_owned));
        let Some(((chart, link), xml)) = chart.zip(link).and_then(|(chart, link)| Some((self.base.utf8(&chart)?, (chart, link)))).map(|(xml, pair)| (pair, xml)) else { return Ok(()) };
        let mut rels = Rels::raw(&self.output, &to)?;
        if let Some(item) = rels.items.iter_mut().find(|item| item.id == link) {
            item.target = format!("/{chart}");
        }
        self.output.put(rels_path(&to), rels.xml());
        let colors = Colors::of(&self.base, &from)?;
        self.output.put(chart, colors.fixed(&xml));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_colours_become_fixed() {
        let colors = Colors { theme: Theme::default(), map: default_map() };
        let xml = "<a:schemeClr val=\"accent1\"/><a:schemeClr val=\"tx1\"><a:lumMod val=\"5\"/></a:schemeClr><a:schemeClr val=\"phClr\"></a:schemeClr>";
        assert_eq!(colors.fixed(xml), "<a:srgbClr val=\"4472C4\"/><a:srgbClr val=\"000000\"><a:lumMod val=\"5\"/></a:srgbClr><a:schemeClr val=\"phClr\"></a:schemeClr>");
    }
}
