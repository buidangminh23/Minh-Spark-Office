mod address;
mod color;
mod error;
mod formula;
mod json;
mod links;
mod package;
mod sheet;
mod strings;
mod styles;
mod write;
mod xml;

pub use error::ExcelError;

use address::Area;
use color::Theme;
use json::push_text;
use links::Target;
use package::{Package, Relation};
use serde_json::{json, Map, Value as Json};
use sheet::SheetData;
use std::collections::HashSet;
use styles::{Families, Styles};
use write::{Named, Writer};
use xml::Element;

const WORKBOOK: &str = "xl/workbook.xml";
const STYLES: &str = "xl/styles.xml";
const APP_VERSION: &str = "0.1.0";
const LOCALE: &str = "viVN";
const BUILT_IN_NAME: &str = "_xlnm.";
const NAMES_RESOURCE: &str = "SHEET_DEFINED_NAME_PLUGIN";
const FILTER_RESOURCE: &str = "SHEET_FILTER_PLUGIN";
const AUTOMATION: &str = "urn:minhspark:office:sheet-automation";
const VIETNAMESE_SCRIPT: &str = "Viet";
const PLAIN_WORKBOOK_PARTS: [&str; 11] =
    ["fileVersion", "workbookPr", "AlternateContent", "revisionPtr", "bookViews", "sheets", "definedNames", "calcPr", "externalReferences", "fileRecoveryPr", "extLst"];
const FULL_EDITOR_PARTS: [&str; 15] = [
    "xl/vbaProject.bin", "xl/comments", "xl/threadedComments/", "xl/drawings/", "xl/charts/", "xl/chartsheets/", "xl/dialogsheets/", "xl/macrosheets/", "xl/pivotTables/", "xl/pivotCache/",
    "xl/slicers/", "xl/timelines/", "xl/tables/", "xl/queryTables/", "xl/richData/",
];

struct Listed {
    named: Named,
    path: String,
}

fn check_parts(package: &mut Package<'_>) -> Result<(), ExcelError> {
    if let Some(part) = package.names().iter().find(|name| FULL_EDITOR_PARTS.iter().any(|part| name.starts_with(part))) {
        return Err(ExcelError::needs(part.clone()));
    }
    let custom: Vec<String> = package.names().iter().filter(|name| name.starts_with("customXml/item") && name.ends_with(".xml")).cloned().collect();
    for path in custom {
        if package.text(&path)?.is_some_and(|text| text.contains(AUTOMATION)) {
            return Err(ExcelError::needs("recorded macros"));
        }
    }
    Ok(())
}

fn is_empty_lock(part: &Element) -> bool {
    part.local() == "workbookProtection" && part.attrs.iter().all(|(name, _)| name.starts_with("xmlns"))
}

fn check_workbook(workbook: &Element) -> Result<(), ExcelError> {
    if &*workbook.name != "workbook" || workbook.get("conformance") == Some("strict") {
        return Err(ExcelError::needs("the strict workbook format"));
    }
    if let Some(part) = workbook.children.iter().find(|part| !PLAIN_WORKBOOK_PARTS.contains(&part.local()) && !is_empty_lock(part)) {
        return Err(ExcelError::needs(part.local()));
    }
    if workbook.child("workbookPr").is_some_and(|properties| properties.is_on("date1904")) {
        return Err(ExcelError::needs("dates counted from 1904"));
    }
    Ok(())
}

fn listed(workbook: &Element, relations: &[Relation]) -> Result<Vec<Listed>, ExcelError> {
    let sheets = workbook.child("sheets").into_iter().flat_map(|sheets| sheets.children("sheet"));
    let list = |sheet: &Element| {
        let relation = relations.iter().find(|relation| Some(relation.id.as_str()) == sheet.relation()).ok_or_else(|| xml::broken("a sheet has no part"))?;
        if relation.kind != "worksheet" || relation.external {
            return Err(ExcelError::needs(relation.kind.clone()));
        }
        let state = sheet.get("state").unwrap_or("visible");
        let named = Named { id: new_id("sheet"), name: sheet.get("name").unwrap_or_default().to_owned(), hidden: state != "visible", very_hidden: state == "veryHidden" };
        Ok(Listed { named, path: relation.target.clone() })
    };
    let found = sheets.map(list).collect::<Result<Vec<_>, _>>()?;
    if found.iter().all(|sheet| sheet.named.hidden) {
        return Err(xml::broken("the workbook shows no sheet"));
    }
    Ok(found)
}

fn new_id(prefix: &str) -> String {
    format!("{prefix}-{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
}

fn read_styles(package: &mut Package<'_>, relations: &[Relation]) -> Result<Styles, ExcelError> {
    let target = |kind: &str| relations.iter().find(|relation| relation.kind == kind && !relation.external).map(|relation| relation.target.clone());
    let sheet = match target("styles") {
        Some(path) => package.xml(&path)?,
        None => None,
    };
    let theme = match target("theme") {
        Some(path) => package.xml(&path)?,
        None => None,
    };
    let fonts = theme.as_ref().and_then(|theme| theme.find("fontScheme"));
    let family = |group: &str| {
        let group = fonts?.child(group)?;
        let local = group.children("font").find(|font| font.get("script") == Some(VIETNAMESE_SCRIPT)).and_then(|font| font.get("typeface")).filter(|name| !name.is_empty());
        local.or_else(|| group.child("latin")?.get("typeface")).filter(|name| !name.is_empty()).map(str::to_owned)
    };
    let families = Families { major: family("majorFont"), minor: family("minorFont") };
    let colors = Theme::read(theme.as_ref().and_then(|theme| theme.find("clrScheme")));
    Ok(Styles::read(sheet.as_ref(), colors, families))
}

fn defined_names(workbook: &Element, sheets: &[Listed]) -> Map<String, Json> {
    let mut found = Map::new();
    for entry in workbook.child("definedNames").into_iter().flat_map(|names| names.children("definedName")) {
        let name = entry.get("name").unwrap_or_default();
        let value = entry.text.trim();
        let is_print = ["print_area", "print_titles"].iter().any(|kept| name.eq_ignore_ascii_case(kept));
        if name.is_empty() || name.starts_with(BUILT_IN_NAME) || is_print || value.is_empty() || value.contains("#REF!") {
            continue;
        }
        let formula = formula::from_excel(value.strip_prefix('=').unwrap_or(value), true);
        let formula = if formula::is_reference(&formula) { formula } else { format!("={formula}") };
        let id = format!("xl-name-{}", found.len() + 1);
        let mut kept = json!({ "id": id, "name": name, "formulaOrRefString": formula });
        if let Some(sheet) = entry.index("localSheetId").and_then(|index| sheets.get(index)) {
            kept["localSheetId"] = sheet.named.id.as_str().into();
        }
        if entry.is_on("hidden") {
            kept["hidden"] = Json::Bool(true);
        }
        found.insert(id, kept);
    }
    found
}

fn section<'a>(source: &'a str, name: &str) -> &'a str {
    let opening = format!("<{name}");
    let Some(start) = source.find(&opening) else { return "" };
    let rest = &source[start..];
    let Some(tag) = rest.find('>') else { return "" };
    if rest[..tag].ends_with('/') {
        return &rest[..=tag];
    }
    let closing = format!("</{name}>");
    rest.find(&closing).map_or("", |end| &rest[..end + closing.len()])
}

fn trimmed_styles(source: &str) -> Option<String> {
    let start = source.find("<styleSheet")?;
    let head = &source[start..=start + source[start..].find('>')?];
    Some(format!("{head}{}{}</styleSheet>", section(source, "dxfs"), section(source, "tableStyles")))
}

fn without_cells(source: &str) -> Option<String> {
    let start = source.find("<sheetData")?;
    let data = section(&source[start..], "sheetData");
    (!data.is_empty()).then(|| format!("{}<sheetData/>{}", &source[..start], &source[start + data.len()..]))
}

fn without_links(text: &mut String, data: &SheetData, shown: &HashSet<Box<str>>) {
    let is_shown = |link: &&sheet::Linked| shown.contains(&link.reference);
    let list = data.link_list.filter(|_| !data.links.is_empty() && data.links.iter().all(|link| is_shown(&link)));
    let single = data.links.iter().rev().filter(|link| list.is_none() && is_shown(link)).map(|link| link.from_end);
    let length = text.len();
    let cut: Vec<_> = list.into_iter().chain(single).collect();
    for (start, end) in cut {
        text.replace_range(length - start..length - end, "");
    }
}

fn filter_model(area: Area, (rows, columns): (u32, u32)) -> Option<Json> {
    let is_inside = area.top < rows && area.left < columns;
    is_inside.then(|| json!({ "ref": { "startRow": area.top, "endRow": area.bottom.min(rows - 1), "startColumn": area.left, "endColumn": area.right.min(columns - 1) }, "filterColumns": [] }))
}

fn source_package(package: &mut Package<'_>, sheets: &[Listed], mut rewritten: Vec<(String, String)>, tagged: Option<Map<String, Json>>, displayed: Option<Json>) -> Result<Json, ExcelError> {
    if let Some(styles) = package.text(STYLES)?.as_deref().and_then(trimmed_styles) {
        rewritten.push((STYLES.to_owned(), styles));
    }
    let archive = package.source_archive(&rewritten)?.ok_or(ExcelError::TooLarge)?;
    let paths: Map<String, Json> = sheets.iter().map(|sheet| (sheet.named.id.clone(), sheet.path.as_str().into())).collect();
    let mut kept = json!({ "archive": archive, "sheets": paths, "order": sheets.iter().map(|sheet| sheet.path.as_str()).collect::<Vec<_>>() });
    if let Some(tagged) = tagged {
        kept["tagged"] = Json::Object(tagged);
    }
    if let Some(displayed) = displayed {
        kept["displayed"] = displayed;
    }
    Ok(kept)
}

pub fn read(file: &[u8], name: &str) -> Result<Vec<u8>, ExcelError> {
    let mut package = Package::open(file)?;
    check_parts(&mut package)?;
    let workbook = package.xml(WORKBOOK)?.ok_or(ExcelError::NotExcel)?;
    check_workbook(&workbook)?;
    let relations = package.relations(WORKBOOK)?;
    let sheets = listed(&workbook, &relations)?;
    let styles = read_styles(&mut package, &relations)?;
    let texts = match relations.iter().find(|relation| relation.kind == "sharedStrings") {
        Some(relation) => package.text(&relation.target)?.map(|text| strings::shared(&text)).transpose()?.unwrap_or_default(),
        None => Vec::new(),
    };
    let mut parsed: Vec<SheetData> = Vec::with_capacity(sheets.len());
    let mut rewritten = Vec::with_capacity(sheets.len());
    for sheet in &sheets {
        let source = package.text(&sheet.path)?.ok_or_else(|| xml::broken("a sheet part is missing"))?;
        parsed.push(sheet::read(&source)?);
        rewritten.push((sheet.path.clone(), without_cells(&source).ok_or_else(|| ExcelError::needs("a sheet without a cell table"))?));
    }
    let is_placed = parsed.iter().any(|sheet| sheet.is_placed);
    let mut writer = Writer::new(&styles, &texts);
    let mut bodies = String::new();
    let mut sizes = Map::new();
    let mut filters = Map::new();
    let targets: Vec<Target<'_>> = sheets.iter().map(|sheet| Target { id: &sheet.named.id, name: &sheet.named.name }).collect();
    for (index, (sheet, data)) in sheets.iter().zip(parsed).enumerate() {
        let relations = if data.links.is_empty() { Vec::new() } else { package.relations(&sheet.path)? };
        let links = links::usable(&data.links, &relations, &targets, index);
        let made = writer.sheet(&sheet.named, &data, is_placed, &links);
        without_links(&mut rewritten[index].1, &data, &made.shown_links);
        filters.extend(data.filter.and_then(|area| filter_model(area, made.size)).map(|model| (sheet.named.id.clone(), model)));
        if !bodies.is_empty() {
            bodies.push(',');
        }
        push_text(&mut bodies, &sheet.named.id);
        bodies.push(':');
        bodies.push_str(&made.json);
        sizes.insert(sheet.named.id.clone(), json!([made.size.0, made.size.1]));
    }
    let title = name.rsplit_once('.').map_or(name, |(title, _)| title);
    let order: Vec<&str> = sheets.iter().map(|sheet| sheet.named.id.as_str()).collect();
    let names = defined_names(&workbook, &sheets);
    let displayed = (!filters.is_empty()).then(|| {
        let shown: Map<String, Json> = filters.iter().map(|(id, model)| (id.clone(), json!({ "model": model }))).collect();
        json!({ "filters": shown, "theme": styles.theme().colors() })
    });
    let kept = [(NAMES_RESOURCE, names), (FILTER_RESOURCE, filters)];
    let resources: Vec<Json> = kept.into_iter().filter(|(_, data)| !data.is_empty()).map(|(name, data)| json!({ "name": name, "data": Json::Object(data).to_string() })).collect();
    let package = source_package(&mut package, &sheets, rewritten, is_placed.then_some(sizes), displayed)?;
    let head = json!({ "id": new_id("wb"), "name": title, "appVersion": APP_VERSION, "locale": LOCALE, "defaultStyle": styles.default_style(), "sheetOrder": order, "resources": resources }).to_string();
    let content = format!(
        "{{\"kind\":\"sheet\",\"workbook\":{},\"styles\":{}}},\"sheets\":{{{bodies}}}}},\"sourcePackage\":{package}}}",
        head.strip_suffix('}').unwrap_or(&head),
        writer.table
    );
    Ok(content.into_bytes())
}
