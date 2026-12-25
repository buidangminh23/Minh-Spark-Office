use super::copy::Copier;
use super::edit::{each_tag, element, tag_name, value_range};
use super::merge::{attribute_number, unfit};
use crate::error::DeckError;
use crate::package::Package;
use crate::rels::{rels_path, Rels};
use crate::write::{sections, Deck, OFFICE, PRESENTATION};
use crate::xml;

const FIRST_LAYOUT_ID: u32 = 2_147_483_648;
const MASTERS: &str = "ppt/slideMasters/";
const NOTES_MASTERS: &str = "ppt/notesMasters/";
const BEFORE_SHOWS: [&str; 3] = ["p:embeddedFontLst", "p:smartTags", "p:notesSz"];
const SHOWS: &str = "p:custShowLst";
const SLIDES: &str = "p:sldIdLst";
const EXTENSIONS: &str = "p:extLst";
const CLOSE: &str = "</p:presentation>";

pub struct Outline {
    xml: String,
    rels: Rels,
}

fn highest_layout(package: &Package, xml: &str) -> u32 {
    let mut highest = FIRST_LAYOUT_ID;
    let mut look = |xml: &str| {
        each_tag(xml, |tag| {
            if matches!(tag_name(tag), "p:sldMasterId" | "p:sldLayoutId") {
                highest = highest.max(attribute_number(tag, "id").unwrap_or(0));
            }
            None
        });
    };
    look(xml);
    package.paths().filter(|path| path.starts_with(MASTERS) && path.ends_with(".xml")).filter_map(|path| package.text(path)).for_each(|xml| look(&xml));
    highest
}

impl Outline {
    pub fn open(package: &Package, rels: Rels) -> Result<Self, DeckError> {
        let xml = package.utf8(PRESENTATION).ok_or(DeckError::NotPresentation)?;
        Ok(Self { xml, rels })
    }

    pub fn put_masters(&mut self, package: &mut Package, copier: &Copier) -> Result<(), DeckError> {
        let mut next = highest_layout(package, &self.xml);
        for path in copier.copied(MASTERS) {
            let master = package.text(&path).unwrap_or_default();
            let numbered = each_tag(&master, |tag| {
                let range = value_range(tag, "id").filter(|_| tag_name(tag) == "p:sldLayoutId")?;
                next += 1;
                let mut tag = tag.to_owned();
                tag.replace_range(range, &next.to_string());
                Some(tag)
            });
            package.put(path.as_str(), numbered);
            next += 1;
            let link = self.rels.add(&format!("{OFFICE}/slideMaster"), &format!("/{path}"));
            let list = element(&self.xml, "p:sldMasterIdLst").ok_or_else(|| unfit("no list of masters"))?;
            self.xml.insert_str(list.end - "</p:sldMasterIdLst>".len(), &format!("<p:sldMasterId id=\"{next}\" r:id=\"{link}\"/>"));
        }
        self.put_notes_master(copier)
    }

    fn put_notes_master(&mut self, copier: &Copier) -> Result<(), DeckError> {
        let copied = copier.copied(NOTES_MASTERS);
        let Some(path) = copied.first().filter(|_| self.rels.by_kind("/notesMaster").is_none()) else { return Ok(()) };
        let link = self.rels.add(&format!("{OFFICE}/notesMaster"), &format!("/{path}"));
        let list = element(&self.xml, "p:sldMasterIdLst").ok_or_else(|| unfit("no list of masters"))?;
        self.xml.insert_str(list.end, &format!("<p:notesMasterIdLst><p:notesMasterId r:id=\"{link}\"/></p:notesMasterIdLst>"));
        Ok(())
    }

    pub fn put_slides(&mut self, deck: &Deck, ids: &[(u32, String)]) -> Result<(), DeckError> {
        let list: String = ids.iter().map(|(id, link)| format!("<p:sldId id=\"{id}\" r:id=\"{link}\"/>")).collect();
        let range = element(&self.xml, SLIDES).ok_or_else(|| unfit("no list of slides"))?;
        self.xml.replace_range(range, &format!("<{SLIDES}>{list}</{SLIDES}>"));
        let links: Vec<String> = ids.iter().map(|(_, link)| link.clone()).collect();
        self.put_shows(&sections::custom_shows(deck, &links))?;
        self.put_sections(deck, &ids.iter().map(|(id, _)| *id).collect::<Vec<_>>())
    }

    fn put_shows(&mut self, shows: &str) -> Result<(), DeckError> {
        let place = match element(&self.xml, SHOWS) {
            Some(range) => range,
            None if shows.is_empty() => return Ok(()),
            None => {
                let end = BEFORE_SHOWS.iter().find_map(|name| element(&self.xml, name)).ok_or_else(|| unfit("no notes size"))?.end;
                end..end
            }
        };
        self.xml.replace_range(place, shows);
        Ok(())
    }

    fn known_sections(&self) -> Result<Vec<(String, String)>, DeckError> {
        let root = xml::parse(&self.xml)?;
        Ok(root.descendants("p14:section").into_iter().filter_map(|node| Some((node.attr("name")?.to_owned(), node.attr("id")?.to_owned()))).collect())
    }

    fn put_sections(&mut self, deck: &Deck, ids: &[u32]) -> Result<(), DeckError> {
        let mut known = self.known_sections()?;
        let mut plans = sections::plan(deck);
        for plan in &mut plans {
            plan.guid = known.iter().position(|(name, _)| *name == plan.name).map(|at| known.remove(at).1);
        }
        let list = sections::extension(&plans, ids);
        let old = self.xml.find(sections::LIST).and_then(|at| Some(self.xml[..at].rfind("<p:ext ")?..at + self.xml[at..].find("</p:ext>")? + "</p:ext>".len()));
        if let Some(range) = old {
            self.xml.replace_range(range, &list);
            self.xml = self.xml.replace("<p:extLst></p:extLst>", "");
            return Ok(());
        }
        if list.is_empty() {
            return Ok(());
        }
        let close = self.xml.rfind(CLOSE).ok_or_else(|| unfit("presentation is not closed"))?;
        let own_list = self.xml[..close].trim_end().strip_suffix("</p:extLst>").map(str::len);
        match own_list {
            Some(at) => self.xml.insert_str(at, &list),
            None => self.xml.insert_str(close, &format!("<{EXTENSIONS}>{list}</{EXTENSIONS}>")),
        }
        Ok(())
    }

    pub fn save(self, package: &mut Package) {
        package.put(PRESENTATION, self.xml);
        package.put(rels_path(PRESENTATION), self.rels.xml());
    }
}
