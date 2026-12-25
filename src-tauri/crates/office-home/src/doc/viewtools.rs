use crate::app::App;
use crate::{Act, OutlineRow, RulerEdge, RulerLine, RulerMarks};
use office_doc::{Edge, Margins, Position, INDENT_STEP, ViewMode};
use serde_json::{json, Map};
use slint::{ModelRc, VecModel};

const LEAST_TEXT: f64 = 160.0;
const MOST_INDENT: f64 = 8.0;

fn ruler_line(edge: Edge, near: f64, far: f64, zoom: f64) -> RulerLine {
    RulerLine { start: edge.start as f32, length: edge.length as f32, near: (near * zoom) as f32, far: (far * zoom) as f32 }
}

impl App {
    pub(super) fn doc_view_act(&self, act: Act, value: &str) -> bool {
        let docs = self.docs();
        match act {
            Act::DocPanel => {
                let outlining = value == "outline";
                let open = value != "close" && !(docs.get_panel() && docs.get_outlining() == outlining);
                docs.set_outlining(outlining);
                docs.set_panel(open);
            }
            Act::DocRuler => docs.set_ruler(!docs.get_ruler()),
            Act::DocReading => docs.set_reading(!docs.get_reading()),
            _ => return false,
        }
        self.show_doc_tools();
        self.editor().set_focus_turn(self.editor().get_focus_turn().wrapping_add(1));
        true
    }

    pub(super) fn show_doc_tools(&self) {
        if self.docs().get_panel() {
            self.show_outline();
        }
        self.show_ruler();
    }

    fn show_outline(&self) {
        let rows = self.with_writing(|writing| {
            let here = writing.document.selection().head.path.first().copied().unwrap_or_default();
            let sections = writing.document.sections();
            let current = sections.iter().rev().find(|section| section.block <= here).map(|section| section.block);
            sections.into_iter().map(|section| OutlineRow { on: current == Some(section.block), label: section.label.trim().into(), level: i32::from(section.level), block: section.block as i32 }).collect::<Vec<_>>()
        });
        self.docs().set_outline(ModelRc::new(VecModel::from(rows.unwrap_or_default())));
    }

    pub(super) fn show_ruler(&self) {
        let docs = self.docs();
        docs.set_paged(self.with_writing(|writing| writing.view.mode() == ViewMode::Pages) != Some(false));
        if !docs.get_ruler() {
            return;
        }
        let Some((across, down, marks)) = self.with_writing(|writing| {
            let zoom = f64::from(writing.view.zoom());
            let margins = writing.view.margins();
            let (wide, tall) = writing.view.page_edges();
            let indents = writing.document.indents();
            let marks = RulerMarks { shown: true, first: (indents.first * zoom) as f32, left: (indents.left * zoom) as f32, right: (indents.right * zoom) as f32 };
            (ruler_line(wide, margins.left, margins.right, zoom), ruler_line(tall, margins.top, margins.bottom, zoom), marks)
        }) else {
            return;
        };
        docs.set_across(across);
        docs.set_down(down);
        docs.set_marks(marks);
    }

    pub(super) fn go_to_section(&self, block: i32) {
        if let Ok(block) = usize::try_from(block) {
            self.go_to_place(Position::new(vec![block], 0));
        }
    }

    pub(super) fn change_section(&self, block: i32, work: impl FnOnce(&mut office_doc::Document, usize) -> bool) {
        let Ok(block) = usize::try_from(block) else { return };
        self.change_doc(|document| {
            work(document, block);
        });
    }

    pub(super) fn pull_ruler(&self, edge: RulerEdge, to: f32) {
        let Some((zoom, margins, (width, height))) = self.with_writing(|writing| {
            let zoom = f64::from(writing.view.zoom());
            let (across, down) = writing.view.page_edges();
            (zoom, writing.view.margins(), (across.length / zoom, down.length / zoom))
        }) else {
            return;
        };
        let to = (f64::from(to) / zoom).round();
        let within = |room: f64| to.clamp(0.0, (room - LEAST_TEXT).max(0.0));
        let changed = match edge {
            RulerEdge::Left => Margins { left: within(width - margins.right), ..margins },
            RulerEdge::Right => Margins { right: within(width - margins.left), ..margins },
            RulerEdge::Top => Margins { top: within(height - margins.bottom), ..margins },
            RulerEdge::Bottom => Margins { bottom: within(height - margins.top), ..margins },
            _ => return self.pull_indent(edge, to, width - margins.left - margins.right),
        };
        self.change_doc(|document| document.set_page("margins", &json!({ "top": changed.top, "right": changed.right, "bottom": changed.bottom, "left": changed.left })));
    }

    fn pull_indent(&self, edge: RulerEdge, to: f64, width: f64) {
        let most = (width - LEAST_TEXT).max(0.0);
        let (key, value) = match edge {
            RulerEdge::First => ("firstLine", json!(to.clamp(-most, most))),
            RulerEdge::Indent => ("indent", json!((to / INDENT_STEP).round().clamp(0.0, MOST_INDENT) as i64)),
            _ => ("indentRight", json!(to.clamp(0.0, most))),
        };
        self.change_doc(|document| document.set_paragraphs(&Map::from_iter([(key.to_owned(), value)])));
    }
}
