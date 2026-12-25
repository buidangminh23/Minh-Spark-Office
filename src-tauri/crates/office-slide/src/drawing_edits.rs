use crate::cards::formula_of;
use crate::charts::{Chart, ChartKind};
use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId};
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::icons::icon;
use crate::smart::{smart_items, SmartKind};

const NEW_CHART: &str = "Biểu đồ tăng trưởng doanh số";
const NEW_SERIES: [(&str, [f64; 4], &str); 2] = [("Kế hoạch", [30.0, 45.0, 60.0, 80.0], "#64748B"), ("Thực tế", [35.0, 52.0, 75.0, 95.0], "#0284C7")];
const NEW_ITEMS: [(&str, &str, &str); 4] = [("Giai đoạn 1", "Khởi động và lên ý tưởng", "#0284C7"), ("Giai đoạn 2", "Nghiên cứu thị trường", "#059669"), ("Giai đoạn 3", "Sản xuất và thử nghiệm", "#D97706"), ("Giai đoạn 4", "Bàn giao và đánh giá", "#7C3AED")];
const SERIES_COLORS: [&str; 8] = ["#0284C7", "#16A34A", "#F59E0B", "#DC2626", "#7C3AED", "#0D9488", "#DB2777", "#64748B"];
const BULLETS: &str = "•●○■✔➤-*.)";
const MOST_LINES: usize = 8;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ChartTable {
    pub title: String,
    pub categories: String,
    pub series: Vec<String>,
}

fn joined(values: impl Iterator<Item = String>) -> String {
    values.collect::<Vec<_>>().join("; ")
}

fn parts(text: &str) -> impl Iterator<Item = &str> {
    text.split(';').map(str::trim)
}

fn number(text: &str) -> Result<f64, SlideError> {
    let value = text.replace(',', ".").parse::<f64>().ok().filter(|value| value.is_finite());
    value.ok_or_else(|| SlideError::Content(format!("not a number: {text}")))
}

fn row_of(chart: &Chart, index: usize) -> String {
    let series = &chart.series[index];
    let values = if chart.is(ChartKind::Scatter) { joined(series.values.iter().enumerate().map(|(at, value)| format!("{} {value}", series.across_at(at)))) } else { joined(series.values.iter().map(ToString::to_string)) };
    format!("{}: {values}", series.name)
}

fn write_row(fields: &mut Fields, row: &str, is_scatter: bool) -> Result<(), SlideError> {
    let (name, values) = row.rsplit_once(':').ok_or_else(|| SlideError::Content(format!("a series needs a name and values: {row}")))?;
    fields.set("name", name.trim())?;
    let values: Vec<&str> = parts(values).filter(|value| !value.is_empty()).collect();
    if !is_scatter {
        return fields.set("values", &values.into_iter().map(number).collect::<Result<Vec<_>, _>>()?);
    }
    let pairs = values.iter().enumerate().map(|(index, value)| match value.split_once(' ') {
        Some((across, up)) => Ok((number(across)?, number(up.trim())?)),
        None => Ok((index as f64 + 1.0, number(value)?)),
    });
    let (across, up): (Vec<f64>, Vec<f64>) = pairs.collect::<Result<Vec<_>, SlideError>>()?.into_iter().unzip();
    fields.set("xValues", &across)?;
    fields.set("values", &up)
}

impl ChartTable {
    pub fn is_valid(&self) -> bool {
        let is_valid = |row: &String| row.trim().is_empty() || write_row(&mut Fields::default(), row, row.rsplit(':').next().is_some_and(|values| parts(values).any(|pair| pair.contains(' ')))).is_ok();
        self.series.iter().all(is_valid)
    }

    pub fn of(element: &Element) -> Option<Self> {
        let chart = Chart::of(element)?;
        let series = (0..chart.series.len()).map(|index| row_of(&chart, index)).collect();
        Some(Self { title: chart.title.clone(), categories: joined(chart.categories.iter().cloned()), series })
    }

    fn write(&self, element: &Element, fields: &mut Fields) -> Result<(), SlideError> {
        let (Some(chart), Some(before)) = (Chart::of(element), Self::of(element)) else { return Ok(()) };
        if self.title != before.title {
            fields.set("chartTitle", &self.title)?;
        }
        if self.categories != before.categories {
            fields.set("chartCategories", &parts(&self.categories).collect::<Vec<_>>())?;
        }
        if self.series == before.series {
            return Ok(());
        }
        let known: Vec<Fields> = element.fields.get("chartSeries").unwrap_or_default();
        let mut written = Vec::new();
        for (index, row) in self.series.iter().enumerate().filter(|(_, row)| !row.trim().is_empty()) {
            let mut series = known.get(index).cloned().unwrap_or_default();
            if known.get(index).is_none() {
                series.set("color", SERIES_COLORS[index % SERIES_COLORS.len()])?;
            }
            if before.series.get(index) != Some(row) {
                write_row(&mut series, row, chart.is(ChartKind::Scatter))?;
            }
            written.push(series);
        }
        fields.set("chartSeries", &written)
    }
}

fn item(title: &str, detail: &str, color: &str) -> Result<Fields, SlideError> {
    let mut item = Fields::default();
    for (key, value) in [("title", title), ("desc", detail), ("color", color)] {
        item.set(key, value)?;
    }
    Ok(item)
}

pub fn smart_rows(element: &Element) -> Vec<(String, String)> {
    smart_items(element).iter().map(|item| (item.text("title").unwrap_or_default(), item.text("desc").unwrap_or_default())).collect()
}

fn split_line(line: &str) -> (String, String) {
    let breaks = line.char_indices().filter(|(at, letter)| ":–-".contains(*letter) && line[at + letter.len_utf8()..].starts_with(char::is_whitespace));
    match breaks.map(|(at, letter)| (at, at + letter.len_utf8())).next() {
        Some((end, start)) => (line[..end].trim().to_owned(), line[start..].trim().to_owned()),
        None => (line.trim().to_owned(), String::new()),
    }
}

impl Document {
    pub fn add_chart(&mut self, slide: usize, kind: ChartKind) -> Result<ElementId, SlideError> {
        let mut fields = placed("el-chart", "chart")?;
        fields.set("chartType", kind.id())?;
        fields.set("chartTitle", NEW_CHART)?;
        fields.set("chartCategories", &["Q1", "Q2", "Q3", "Q4"])?;
        let mut all = Vec::new();
        for (name, values, color) in NEW_SERIES {
            let mut series = Fields::default();
            series.set("name", name)?;
            series.set("values", &values.map(|value| value as i64))?;
            series.set("color", color)?;
            all.push(series);
        }
        fields.set("chartSeries", &all)?;
        put_frame(&mut fields, [15.0, 20.0, 70.0, 60.0])?;
        self.add(slide, fields)
    }

    pub fn set_chart_kind(&mut self, slide: usize, ids: &[ElementId], kind: ChartKind) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| if Chart::of(element).is_some() { fields.set("chartType", kind.id()) } else { Ok(()) })
    }

    pub fn set_chart_table(&mut self, slide: usize, id: &ElementId, table: &ChartTable) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| table.write(element, fields))
    }

    pub fn add_smart_art(&mut self, slide: usize, kind: SmartKind) -> Result<ElementId, SlideError> {
        let mut fields = placed("el-smartart", "smartart")?;
        fields.set("smartArtType", kind.id())?;
        fields.set("smartArtItems", &NEW_ITEMS.iter().map(|(title, detail, color)| item(title, detail, color)).collect::<Result<Vec<_>, _>>()?)?;
        put_frame(&mut fields, [8.0, 25.0, 84.0, 50.0])?;
        self.add(slide, fields)
    }

    pub fn set_smart_kind(&mut self, slide: usize, ids: &[ElementId], kind: SmartKind) -> Result<(), SlideError> {
        let look = self.look();
        let colors = [look.primary, look.secondary, look.accent, look.title];
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if fields.text("type").as_deref() == Some("smartart") {
                return fields.set("smartArtType", kind.id());
            }
            let text = element.text();
            let strip = |line: &str| line.trim_start_matches(|letter: char| letter.is_whitespace() || letter.is_ascii_digit() || BULLETS.contains(letter)).trim().to_owned();
            let lines: Vec<String> = text.lines().map(strip).filter(|line| !line.is_empty()).take(MOST_LINES).collect();
            if !element.holds_text() || lines.is_empty() {
                return Ok(());
            }
            let rows = lines.iter().map(|line| split_line(line)).zip(colors.iter().cycle());
            let items = rows.map(|((title, detail), color)| item(&title, &detail, color)).collect::<Result<Vec<_>, _>>()?;
            fields.remove("text");
            fields.set("type", "smartart")?;
            fields.set("smartArtType", kind.id())?;
            fields.set("smartArtItems", &items)
        })
    }

    pub fn set_smart_rows(&mut self, slide: usize, id: &ElementId, rows: &[(String, String)]) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| {
            let known: Vec<Fields> = element.fields.get("smartArtItems").unwrap_or_default();
            let mut items = Vec::new();
            for (index, (title, detail)) in rows.iter().enumerate().filter(|(_, (title, detail))| !title.is_empty() || !detail.is_empty()) {
                let mut item = match known.get(index) {
                    Some(item) => item.clone(),
                    None => item("", "", SERIES_COLORS[index % SERIES_COLORS.len()])?,
                };
                item.set("title", title)?;
                item.set("desc", detail)?;
                items.push(item);
            }
            fields.set("smartArtItems", &items)
        })
    }

    pub fn add_icon(&mut self, slide: usize, id: &str) -> Result<ElementId, SlideError> {
        let known = icon(id).ok_or_else(|| SlideError::Content(format!("unknown icon {id}")))?;
        let mut fields = placed("icon", "icon")?;
        fields.set("iconName", known.id)?;
        put_frame(&mut fields, [45.0, 40.0, 10.0, 17.0])?;
        fields.set("fill", &self.look().primary)?;
        fields.set("name", &format!("Biểu tượng {id}"))?;
        fields.set("altText", known.id)?;
        self.add(slide, fields)
    }

    pub fn add_formula(&mut self, slide: usize, latex: &str) -> Result<ElementId, SlideError> {
        let mut fields = placed("el-math", "math")?;
        put_frame(&mut fields, [20.0, 35.0, 60.0, 25.0])?;
        fields.set("mathFormula", latex)?;
        self.add(slide, fields)
    }

    pub fn set_formula(&mut self, slide: usize, id: &ElementId, latex: &str) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| if formula_of(element) == latex { Ok(()) } else { fields.set("mathFormula", latex) })
    }

    pub fn formula(&self, slide: usize, id: &ElementId) -> Option<String> {
        let element = self.element(slide, id).ok()?;
        (element.fields.text("type").as_deref() == Some("math")).then(|| formula_of(element))
    }
}
