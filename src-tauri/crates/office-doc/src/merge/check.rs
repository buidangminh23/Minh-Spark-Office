use super::condition::Condition;
use super::mail::is_mail_address;
use super::recipients::Recipients;
use super::render::{merge_atoms, options_of};
use crate::atom::{Atom, AtomKind};
use crate::document::Document;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Trouble {
    UnknownField(String),
    UnknownRuleField(String),
    Unmapped(String),
    NobodyPicked,
    Missing(usize, Vec<String>),
    WrongMail(usize, String),
    NoMail(usize),
}

fn trouble_of(atom: &Atom, list: &Recipients) -> Option<Trouble> {
    match atom.word("kind").as_str() {
        "if" | "skipif" | "nextif" => Some(Condition::read(&options_of(atom)).field).filter(|field| !field.is_empty() && list.column(field).is_none()).map(Trouble::UnknownRuleField),
        "address" | "greeting" if !list.is_mapped() => Some(Trouble::Unmapped(atom.merge_name().to_owned())),
        _ => None,
    }
}

impl Document {
    fn merge_fields(&self) -> Vec<String> {
        let mut fields: Vec<String> = Vec::new();
        for atom in merge_atoms(&self.blocks).iter().filter(|atom| atom.kind == AtomKind::MergeField) {
            let name = atom.word("name");
            if !fields.contains(&name) {
                fields.push(name);
            }
        }
        fields
    }

    pub fn merge_troubles(&self, list: &Recipients, mail: Option<Option<usize>>) -> Vec<Trouble> {
        let (known, unknown): (Vec<String>, Vec<String>) = self.merge_fields().into_iter().partition(|field| list.column(field).is_some());
        let mut found: Vec<Trouble> = unknown.into_iter().map(Trouble::UnknownField).collect();
        found.extend(merge_atoms(&self.blocks).iter().filter(|atom| atom.kind == AtomKind::MergeBlock).filter_map(|atom| trouble_of(atom, list)));
        let active = list.active();
        if active.is_empty() {
            found.push(Trouble::NobodyPicked);
        }
        for row in active {
            let missing: Vec<String> = known.iter().filter(|field| list.value(Some(row), field).trim().is_empty()).cloned().collect();
            if !missing.is_empty() {
                found.push(Trouble::Missing(row, missing));
            }
            let Some(column) = mail else { continue };
            let address = column.and_then(|column| list.rows[row].get(column)).map_or("", |address| address.trim());
            match address {
                "" => found.push(Trouble::NoMail(row)),
                address if !is_mail_address(address) => found.push(Trouble::WrongMail(row, address.to_owned())),
                _ => {}
            }
        }
        found
    }
}
