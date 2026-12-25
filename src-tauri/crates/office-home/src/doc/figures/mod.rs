mod axes;
mod bars;
mod board;
mod chart;
mod data;
mod diagram;
mod groups;
mod lines;
mod outline;
mod plans;
mod rounds;
mod rows;
mod spread;

pub(super) use chart::chart_source;
pub(super) use data::Data;
pub(super) use diagram::{diagram_label, diagram_source};

use serde::Deserialize;
use std::collections::HashMap;

const CHARTS: &str = include_str!("charts.json");
const DIAGRAMS: &str = include_str!("diagrams.json");
const SAMPLES: &str = include_str!("samples.json");

#[derive(Deserialize)]
pub(super) struct Kind {
    pub id: String,
    pub label: String,
    pub group: String,
    pub title: String,
    #[serde(default)]
    pub raw: String,
}

#[derive(Deserialize)]
pub(super) struct Palette {
    pub id: String,
    pub label: String,
    colors: Vec<String>,
}

#[derive(Default, Deserialize)]
pub(super) struct Catalog {
    pub kinds: Vec<Kind>,
    pub palettes: Vec<Palette>,
}

impl Catalog {
    fn read(source: &str, name: &str) -> Self {
        let mut catalog: Self = serde_json::from_str(source).unwrap_or_default();
        let mut samples: HashMap<String, HashMap<String, String>> = serde_json::from_str(SAMPLES).unwrap_or_default();
        let mut samples = samples.remove(name).unwrap_or_default();
        for kind in &mut catalog.kinds {
            kind.raw = samples.remove(&kind.id).unwrap_or_default();
        }
        catalog
    }

    pub fn charts() -> Self {
        Self::read(CHARTS, "charts")
    }

    pub fn diagrams() -> Self {
        Self::read(DIAGRAMS, "diagrams")
    }

    pub fn kind(&self, id: &str) -> Option<&Kind> {
        self.kinds.iter().find(|kind| kind.id == id)
    }

    fn colors(&self, id: &str) -> Vec<String> {
        let wanted = self.palettes.iter().find(|palette| palette.id == id).or(self.palettes.first());
        wanted.map(|palette| palette.colors.clone()).unwrap_or_default()
    }
}
