use super::compare::{same_comments, slides_of, Step};
use super::copy::{drop_orphans, Copier};
use super::edit::{scaled, value, without_links};
use super::outline::Outline;
use crate::error::DeckError;
use crate::js::{Lookup, Object};
use crate::package::Package;
use crate::rels::{rels_path, resolve, Rels};
use crate::write::comments::{self, Slot};
use crate::write::{self, Deck, Marks, Types, OFFICE, PRESENTATION};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const NOTES_MASTER: &str = "/notesMaster";
const SCALED: [&str; 3] = ["ppt/slides/", "ppt/slideLayouts/", "ppt/slideMasters/"];

pub struct Entry {
    pub id: u32,
    pub link: String,
    pub path: String,
}

pub struct Merge<'a> {
    pub base: Package,
    pub output: Package,
    pub before: &'a Object,
    pub after: &'a Object,
    pub entries: Vec<Entry>,
    pub steps: Vec<Step>,
    pub paths: Vec<String>,
    pub size: [i64; 2],
}

pub fn unfit(detail: &str) -> DeckError {
    DeckError::Package(detail.to_owned())
}

fn entries(package: &Package) -> Result<(Vec<Entry>, [i64; 2]), DeckError> {
    let root = package.xml(PRESENTATION)?.ok_or(DeckError::NotPresentation)?;
    let rels = Rels::read(package, PRESENTATION)?;
    let list = root.first("p:sldIdLst").into_iter().flat_map(|list| list.named("p:sldId"));
    let entries: Option<Vec<Entry>> = list.map(|node| {
        let link = node.attr("r:id")?;
        Some(Entry { id: node.attr("id")?.parse().ok()?, link: link.to_owned(), path: rels.part(link)?.to_owned() })
    }).collect();
    let side = |name: &str| root.first("p:sldSz")?.attr(name)?.parse::<i64>().ok().filter(|side| *side > 0);
    let size = side("cx").zip(side("cy")).ok_or_else(|| unfit("missing slide size"))?;
    Ok((entries.ok_or_else(|| unfit("unreadable slide list"))?, size.into()))
}

fn quiet(presentation: &Object) -> Object {
    let mut quiet = presentation.clone();
    for slide in quiet.get_mut("slides").and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut) {
        slide.remove("comments");
    }
    quiet
}

impl<'a> Merge<'a> {
    pub fn new(base: Package, before: &'a Object, after: &'a Object) -> Result<Self, DeckError> {
        let (entries, size) = entries(&base)?;
        let steps = super::compare::plan(&slides_of(before), &slides_of(after));
        if entries.len() != slides_of(before).len() {
            return Err(unfit("slide list does not match"));
        }
        Ok(Self { output: base.clone(), base, before, after, entries, steps, paths: Vec::new(), size })
    }

    pub fn is_untouched(&self) -> bool {
        self.steps.len() == self.entries.len() && self.steps.iter().enumerate().all(|(index, step)| *step == Step::Kept(index))
    }

    fn copy_slides<'p>(&mut self, fresh: &'p Package) -> Result<Copier<'p>, DeckError> {
        let mut copier = Copier::new(fresh, &self.output);
        for (index, step) in self.steps.iter().enumerate() {
            if let Step::Kept(origin) = step {
                copier.alias(write::slide_path(index), self.entries[*origin].path.clone());
            }
        }
        let master = |package: &Package| Ok::<_, DeckError>(Rels::read(package, PRESENTATION)?.by_kind(NOTES_MASTER).map(str::to_owned));
        if let (Some(fresh), Some(own)) = (master(fresh)?, master(&self.output)?) {
            copier.alias(fresh, own);
        }
        for index in 0..self.steps.len() {
            let path = copier.copy(&mut self.output, &write::slide_path(index))?.ok_or_else(|| unfit("generated slide is missing"))?;
            self.paths.push(path);
        }
        Ok(copier)
    }

    fn rescale(&mut self, copier: &Copier, built: [i64; 2]) {
        if built == self.size {
            return;
        }
        let factors = [0, 1].map(|axis| self.size[axis] as f64 / built[axis] as f64);
        let kept: BTreeSet<&str> = self.entries.iter().map(|entry| entry.path.as_str()).collect();
        for path in SCALED.iter().flat_map(|folder| copier.copied(folder)).filter(|path| !kept.contains(path.as_str())) {
            if let Some(xml) = self.output.text(&path) {
                self.output.put(path, scaled(&xml, factors));
            }
        }
    }

    fn relink(&mut self) -> Result<(), DeckError> {
        let mut gone: BTreeMap<String, Option<String>> = self.entries.iter().enumerate().filter(|(index, _)| !self.steps.contains(&Step::Kept(*index))).map(|(_, entry)| (entry.path.clone(), None)).collect();
        for (step, path) in self.steps.iter().zip(&self.paths) {
            if let Step::Built(Some(origin)) = step {
                gone.insert(self.entries[*origin].path.clone(), Some(path.clone()));
            }
        }
        let parts: Vec<String> = self.output.paths().filter(|path| *path != PRESENTATION && !path.ends_with(".rels") && !gone.contains_key(*path)).map(str::to_owned).collect();
        for part in parts {
            self.relink_part(&part, &gone)?;
        }
        Ok(())
    }

    fn relink_part(&mut self, part: &str, gone: &BTreeMap<String, Option<String>>) -> Result<(), DeckError> {
        let mut rels = Rels::raw(&self.output, part)?;
        let (mut lost, mut changed) = (BTreeSet::new(), false);
        rels.items.retain_mut(|item| {
            let target = gone.get(&resolve(part, &item.target)).filter(|_| !item.external && item.kind.ends_with("/slide"));
            changed |= target.is_some();
            match target {
                Some(Some(target)) => item.target = format!("/{target}"),
                Some(None) => drop(lost.insert(item.id.clone())),
                None => {}
            }
            target != Some(&None)
        });
        if changed {
            self.output.put(rels_path(part), rels.xml());
        }
        if let Some(xml) = self.output.utf8(part).filter(|_| !lost.is_empty()) {
            self.output.put(part, without_links(&xml, &lost));
        }
        Ok(())
    }

    fn slide_ids(&self, rels: &mut Rels) -> Vec<(u32, String)> {
        let links: BTreeSet<&str> = self.entries.iter().map(|entry| entry.link.as_str()).collect();
        let mut next = self.entries.iter().map(|entry| entry.id).max().unwrap_or(0).max(write::FIRST_SLIDE_ID - 1);
        let mut free = rels.free_number();
        rels.items.retain(|item| !links.contains(item.id.as_str()));
        self.steps.iter().zip(&self.paths).map(|(step, path)| {
            let (id, link) = match step {
                Step::Kept(origin) | Step::Built(Some(origin)) => (self.entries[*origin].id, self.entries[*origin].link.clone()),
                Step::Built(None) => {
                    next += 1;
                    free += 1;
                    (next, format!("rId{}", free - 1))
                }
            };
            rels.put(&link, &format!("{OFFICE}/slide"), &format!("/{path}"));
            (id, link)
        }).collect()
    }

    fn slots(&self, ids: &[(u32, String)], marks: &[Marks]) -> Vec<Slot<'a>> {
        slides_of(self.after).into_iter().enumerate().map(|(index, slide)| {
            let own = || slide.list("elements").iter().filter_map(Value::as_object).filter_map(|element| Some((element.text("id")?.to_owned(), element.float("sourceShapeId")? as u32))).collect();
            let marks = if matches!(self.steps[index], Step::Kept(_)) { own() } else { marks.get(index).cloned().unwrap_or_default() };
            Slot { slide, path: self.paths[index].clone(), id: ids[index].0, marks }
        }).collect()
    }

    fn put_comments(&mut self, slots: Vec<Slot>) -> Result<bool, DeckError> {
        let before = slides_of(self.before);
        let mut legacy = false;
        for slot in &slots {
            legacy |= comments::is_legacy(&self.output, &slot.path)?;
        }
        let same = |index: usize, slot: &Slot| match self.steps[index] {
            Step::Kept(origin) => same_comments(before[origin], slot.slide),
            Step::Built(_) => slot.slide.list("comments").is_empty(),
        };
        let (kept, changed): (Vec<_>, Vec<_>) = slots.into_iter().enumerate().partition(|(index, slot)| same(*index, slot));
        if changed.is_empty() {
            return Ok(false);
        }
        let [kept, mut changed] = [kept, changed].map(|slots| slots.into_iter().map(|(_, slot)| slot).collect::<Vec<_>>());
        if !legacy {
            comments::put_beside(&mut self.output, &changed, (self.size, &kept))?;
            return Ok(true);
        }
        changed.extend(kept);
        comments::put(&mut self.output, &changed, self.size)?;
        let mut rels = Rels::raw(&self.output, PRESENTATION)?;
        rels.items.retain(|item| !item.kind.ends_with("/commentAuthors"));
        self.output.put(rels_path(PRESENTATION), rels.xml());
        Ok(true)
    }

    pub fn comments_only(mut self) -> Result<Option<Package>, DeckError> {
        self.paths = self.entries.iter().map(|entry| entry.path.clone()).collect();
        let ids: Vec<(u32, String)> = self.entries.iter().map(|entry| (entry.id, entry.link.clone())).collect();
        let slots = self.slots(&ids, &[]);
        if !self.put_comments(slots)? {
            return Ok(None);
        }
        self.finish().map(Some)
    }

    fn finish(mut self) -> Result<Package, DeckError> {
        drop_orphans(&mut self.output, &self.base)?;
        Types::read(&self.base)?.put(&mut self.output);
        Ok(self.output)
    }

    pub fn package(mut self, title: &str) -> Result<Package, DeckError> {
        let after = quiet(self.after);
        let deck = Deck::new(&after);
        let built = write::build(&deck, title)?;
        let copier = self.copy_slides(&built.package)?;
        self.rescale(&copier, built.size);
        self.keep_charts(&built)?;
        self.relink()?;
        let mut rels = Rels::raw(&self.output, PRESENTATION)?;
        let ids = self.slide_ids(&mut rels);
        let mut outline = Outline::open(&self.output, rels)?;
        outline.put_masters(&mut self.output, &copier)?;
        outline.put_slides(&deck, &ids)?;
        outline.save(&mut self.output);
        let slots = self.slots(&ids, &built.marks);
        self.put_comments(slots)?;
        self.finish()
    }
}

pub fn attribute_number(tag: &str, name: &str) -> Option<u32> {
    value(tag, name)?.parse().ok()
}
