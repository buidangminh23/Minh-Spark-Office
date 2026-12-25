use crate::error::DeckError;
use crate::package::{Package, CONTENT_TYPES};
use crate::rels::{rels_path, resolve, Rels};
use std::collections::{BTreeMap, BTreeSet};

const MEDIA: &str = "ppt/media/";

pub struct Copier<'a> {
    source: &'a Package,
    names: BTreeMap<String, String>,
    waiting: Vec<String>,
    taken: BTreeSet<String>,
}

fn numbered(path: &str, taken: &BTreeSet<String>) -> String {
    let (stem, extension) = path.rsplit_once('.').unwrap_or((path, ""));
    let stem = stem.trim_end_matches(|letter: char| letter.is_ascii_digit());
    let mut number = 1_u32;
    loop {
        let name = format!("{stem}{number}.{extension}");
        if !taken.contains(&name.to_ascii_lowercase()) {
            return name;
        }
        number += 1;
    }
}

impl<'a> Copier<'a> {
    pub fn new(source: &'a Package, output: &Package) -> Self {
        Self { source, names: BTreeMap::new(), waiting: Vec::new(), taken: output.paths().map(str::to_ascii_lowercase).collect() }
    }

    pub fn alias(&mut self, source: String, output: String) {
        self.names.insert(source, output);
    }

    fn claim(&mut self, output: &mut Package, path: &str) -> Option<String> {
        if let Some(known) = self.names.get(path) {
            return Some(known.clone());
        }
        let data = self.source.bytes(path)?;
        let same = output.paths().find(|known| path.starts_with(MEDIA) && known.starts_with(MEDIA) && output.bytes(known) == Some(data)).map(str::to_owned);
        let name = same.unwrap_or_else(|| {
            let free = !self.taken.contains(&path.to_ascii_lowercase());
            let name = if free { path.to_owned() } else { numbered(path, &self.taken) };
            self.taken.insert(name.to_ascii_lowercase());
            output.put(name.as_str(), data);
            self.waiting.push(path.to_owned());
            name
        });
        self.names.insert(path.to_owned(), name.clone());
        Some(name)
    }

    pub fn copy(&mut self, output: &mut Package, path: &str) -> Result<Option<String>, DeckError> {
        let name = self.claim(output, path);
        while let Some(part) = self.waiting.pop() {
            let mut rels = Rels::raw(self.source, &part)?;
            if rels.items.is_empty() {
                continue;
            }
            rels.items.retain_mut(|item| {
                let target = if item.external { return true } else { self.claim(output, &resolve(&part, &item.target)) };
                item.target = target.as_ref().map(|target| format!("/{target}")).unwrap_or_default();
                target.is_some()
            });
            if let Some(name) = self.names.get(&part) {
                output.put(rels_path(name), rels.xml());
            }
        }
        Ok(name)
    }

    pub fn copied(&self, folder: &str) -> Vec<String> {
        self.names.iter().filter(|(source, _)| source.starts_with(folder)).map(|(_, name)| name.clone()).collect()
    }
}

fn reachable(package: &Package) -> Result<BTreeSet<String>, DeckError> {
    let mut found = BTreeSet::new();
    let mut waiting = vec![String::new()];
    while let Some(part) = waiting.pop() {
        for item in Rels::raw(package, &part)?.items.into_iter().filter(|item| !item.external) {
            let target = resolve(&part, &item.target);
            if package.has(&target) && found.insert(target.clone()) {
                waiting.push(target);
            }
        }
    }
    Ok(found)
}

pub fn drop_orphans(package: &mut Package, base: &Package) -> Result<(), DeckError> {
    let (before, after) = (reachable(base)?, reachable(package)?);
    let is_orphan = |path: &str| !path.ends_with(".rels") && path != CONTENT_TYPES && !after.contains(path) && (before.contains(path) || !base.has(path));
    let orphans: Vec<String> = package.paths().filter(|path| is_orphan(path)).map(str::to_owned).collect();
    for path in orphans {
        package.remove(&path);
        package.remove(&rels_path(&path));
    }
    Ok(())
}
