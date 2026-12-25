use crate::clones::{remap_triggers, Renamed};
use crate::document::Document;
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::finding::cells;
use crate::ids::fresh;
use crate::links::follow_text;
use crate::ranges::{follow_change, Change};
use crate::slide::Slide;
use crate::slides::renamed_comments;
use std::collections::HashMap;
use std::ops::Range;
use unicode_normalization::UnicodeNormalization;

const OPEN: &str = "{{";
const CLOSE: &str = "}}";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MergeList {
    headers: Vec<String>,
    records: Vec<Vec<String>>,
}

fn key_of(name: &str) -> String {
    name.nfc().collect::<String>().trim().to_owned()
}

fn tags(text: &str) -> Vec<(Range<usize>, String)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(start) = text[at..].find(OPEN).map(|start| at + start) {
        let inside = start + OPEN.len();
        let end = inside + text[inside..].find(['{', '}']).unwrap_or(text.len() - inside);
        if end > inside && text[end..].starts_with(CLOSE) {
            at = end + CLOSE.len();
            found.push((start..at, key_of(&text[inside..end])));
        } else {
            at = start + 1;
        }
    }
    found
}

impl MergeList {
    pub fn of(rows: Vec<Vec<String>>) -> Self {
        let trimmed = |row: Vec<String>| row.into_iter().map(|cell| cell.trim().to_owned()).collect::<Vec<_>>();
        let mut rows = rows.into_iter().map(trimmed).filter(|row| row.iter().any(|cell| !cell.is_empty()));
        let headers = rows.next().unwrap_or_default().iter().map(|name| key_of(name)).collect();
        Self { headers, records: rows.collect() }
    }

    pub fn len(&self) -> usize {
        self.records.len()
    }

    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    fn value(&self, record: &[String], name: &str) -> Option<String> {
        let column = self.headers.iter().position(|header| !header.is_empty() && header == name)?;
        Some(record.get(column).cloned().unwrap_or_default())
    }

    fn filled(&self, text: &str, record: &[String]) -> String {
        let mut filled = text.to_owned();
        for (range, name) in tags(text).into_iter().rev() {
            if let Some(value) = self.value(record, &name) {
                filled.replace_range(range, &value);
            }
        }
        filled
    }

    fn fill_text(&self, fields: &mut Fields, text: &str, record: &[String]) -> Result<(), SlideError> {
        let mut text = text.to_owned();
        for (range, name) in tags(&text).into_iter().rev() {
            let Some(value) = self.value(record, &name) else { continue };
            let mut next = text.clone();
            next.replace_range(range.clone(), &value);
            follow_text(fields, &text, &next)?;
            follow_change(fields, &text, &next, &Change { range, text: &value })?;
            text = next;
        }
        fields.set("text", &text)
    }

    fn element(&self, element: &Element, (id, group): (&ElementId, Option<&String>), record: &[String]) -> Result<Element, SlideError> {
        let mut fields = element.fields.clone();
        fields.set("id", id.as_ref())?;
        if let Some(group) = group {
            fields.set("groupId", group)?;
        }
        if !element.text().is_empty() {
            self.fill_text(&mut fields, &element.text(), record)?;
        }
        let mut data = cells(element);
        if !data.is_empty() {
            data.iter_mut().flatten().flatten().for_each(|cell| *cell = self.filled(cell, record));
            fields.set("tableData", &data)?;
        }
        Element::new(fields)
    }

    fn notes(&self, slide: &Slide, (index, record): (usize, &[String])) -> String {
        match slide.fields.text("notes").filter(|notes| !notes.trim().is_empty()) {
            Some(notes) => self.filled(&notes, record),
            None => {
                let first = record.first().filter(|name| !name.is_empty()).cloned();
                format!("Tạo tự động từ Trộn Thư (Mail Merge) cho: {}", first.unwrap_or_else(|| format!("Mục #{}", index + 1)))
            }
        }
    }

    fn slide(&self, template: &Slide, (index, record): (usize, &[String])) -> Result<Slide, SlideError> {
        let mut copy = template.clone();
        copy.fields.set("id", &fresh("slide"))?;
        copy.fields.set("notes", &self.notes(template, (index, record)))?;
        let renamed: Renamed = template.elements.iter().map(|element| (element.id.clone(), fresh("el").into())).collect();
        let groups: HashMap<String, String> = template.elements.iter().filter_map(|element| element.group()).map(|group| (group, fresh("grp"))).collect();
        for element in &mut copy.elements {
            let group = element.group().and_then(|group| groups.get(&group));
            *element = self.element(element, (&renamed[&element.id], group), record)?.into();
        }
        remap_triggers(&mut copy.elements, &renamed)?;
        if let Some(comments) = copy.fields.get::<Vec<Fields>>("comments") {
            copy.fields.set("comments", &renamed_comments(comments, &renamed)?)?;
        }
        Ok(copy)
    }
}

impl Document {
    pub fn merge_tags(&self, slide: usize) -> Result<Vec<String>, SlideError> {
        let mut names: Vec<String> = Vec::new();
        for element in &self.slide(slide)?.elements {
            let texts = std::iter::once(element.text()).chain(cells(element).into_iter().flatten().flatten());
            for (_, name) in texts.flat_map(|text| tags(&text)) {
                if !name.is_empty() && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        Ok(names)
    }

    pub fn merge_slides(&mut self, slide: usize, list: &MergeList) -> Result<(), SlideError> {
        let template = self.slide(slide)?.clone();
        let made = list.records.iter().enumerate().map(|(index, record)| list.slide(&template, (index, record)).map(Into::into)).collect::<Result<Vec<_>, _>>()?;
        let slides = self.slides.iter().cloned().chain(made).collect();
        self.put_slides(slide, slides);
        Ok(())
    }
}
