use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::table_grid::TableGrid;

const SERIES_COLORS: [&str; 8] = ["#0284C7", "#7C3AED", "#059669", "#D97706", "#DC2626", "#DB2777", "#0891B2", "#65A30D"];
const LINK: &str = "sheetLink";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SheetLink {
    pub file: String,
    pub name: String,
    pub range: String,
    pub synced: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Series {
    pub name: String,
    pub values: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum LinkedData {
    Table(Vec<Vec<String>>),
    Chart { categories: Vec<String>, series: Vec<Series> },
}

impl SheetLink {
    pub fn of(element: &Element) -> Option<Self> {
        let link: Fields = element.fields.get(LINK)?;
        let word = |key: &str| link.text(key).unwrap_or_default();
        Some(Self { file: word("fileId"), name: word("sheetName"), range: word("range"), synced: word("lastSync") })
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        let mut link: Fields = fields.get(LINK).unwrap_or_default();
        for (key, value) in [("fileId", &self.file), ("sheetName", &self.name), ("range", &self.range), ("lastSync", &self.synced)] {
            link.set(key, value)?;
        }
        fields.set(LINK, &link)
    }
}

fn write_chart(fields: &mut Fields, categories: &[String], series: &[Series]) -> Result<(), SlideError> {
    let known: Vec<Fields> = fields.get("chartSeries").unwrap_or_default();
    let mut written = Vec::new();
    for (index, line) in series.iter().enumerate() {
        let color = known.get(index).and_then(|known| known.text("color")).unwrap_or_else(|| SERIES_COLORS[index % SERIES_COLORS.len()].to_owned());
        let mut one = Fields::default();
        one.set("name", &line.name)?;
        one.set("values", &line.values)?;
        one.set("color", &color)?;
        written.push(one);
    }
    fields.set("chartCategories", categories)?;
    fields.set("chartSeries", &written)
}

impl Document {
    pub fn link_to_sheet(&mut self, slide: usize, id: &ElementId, (link, data): (&SheetLink, &LinkedData)) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| {
            match (data, fields.text("type").as_deref()) {
                (LinkedData::Table(rows), Some("table")) => TableGrid::of(element)?.refilled(rows.clone(), element.fields.flag("tableHeaderRow")).write(fields)?,
                (LinkedData::Chart { categories, series }, Some("chart")) => write_chart(fields, categories, series)?,
                _ => return Err(SlideError::NotEditable),
            }
            link.write(fields)
        })
    }
}
