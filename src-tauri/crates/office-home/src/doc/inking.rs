use crate::app::App;
use crate::desk::menus::{choice, Line};
use crate::{Act, PointerStep, PopupRow};
use office_doc::{Document, Pen, Stroke};
use std::cell::{Cell, RefCell};

struct Preset {
    label: &'static str,
    id: &'static str,
    kind: Pen,
    color: &'static str,
    width: f32,
}

const fn preset(label: &'static str, id: &'static str, kind: Pen, (color, width): (&'static str, f32)) -> Preset {
    Preset { label, id, kind, color, width }
}

const PENS: [Preset; 8] = [
    preset("Bút đen", "pen-black", Pen::Pen, ("#111827", 2.0)),
    preset("Bút đỏ", "pen-red", Pen::Pen, ("#dc2626", 2.0)),
    preset("Bút thiên hà", "pen-galaxy", Pen::Galaxy, ("#7c3aed", 3.0)),
    preset("Bút chì", "pen-pencil", Pen::Pencil, ("#475569", 3.0)),
    preset("Bút dạ vàng", MARKER, Pen::Highlighter, ("#fde047", 5.0)),
    preset("Bút máy xanh", "pen-fountain", Pen::Fountain, ("#1d4ed8", 3.0)),
    preset("Bút xanh lá", "pen-green", Pen::Pen, ("#16a34a", 2.0)),
    preset("Bút hành động", "pen-action", Pen::Action, ("#2563eb", 3.0)),
];
const MARKER: &str = "pen-highlight";
const WIDTHS: [&str; 6] = ["1", "2", "3", "5", "8", "12"];
const WIDTH: &str = "width-";
const STOP: &str = "stop";
const CLEAR: &str = "clear";

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Tool {
    #[default]
    None,
    Draw,
    Rub,
}

pub(super) struct Inking {
    tool: Cell<Tool>,
    pen: Cell<&'static Preset>,
    color: RefCell<String>,
    width: Cell<f32>,
    is_down: Cell<bool>,
}

impl Default for Inking {
    fn default() -> Self {
        let pen = &PENS[0];
        Self { tool: Cell::default(), pen: Cell::new(pen), color: RefCell::new(pen.color.to_owned()), width: Cell::new(pen.width), is_down: Cell::default() }
    }
}

impl Inking {
    fn take(&self, pen: &'static Preset) {
        self.pen.set(pen);
        self.color.replace(pen.color.to_owned());
        self.width.set(pen.width);
        self.tool.set(Tool::Draw);
    }

    fn stroke(&self) -> Stroke {
        let kind = self.pen.get().kind;
        Stroke { color: self.color.borrow().clone(), width: self.width.get() * kind.swell(), opacity: kind.opacity(), points: Vec::new(), kind }
    }

    pub fn is_on(&self) -> bool {
        self.tool.get() != Tool::None
    }

    pub fn is_marking(&self) -> bool {
        self.tool.get() == Tool::Draw && self.pen.get().id == MARKER
    }

    pub fn is_rubbing(&self) -> bool {
        self.tool.get() == Tool::Rub
    }
}

impl App {
    pub(super) fn doc_pen_rows(&self) -> Vec<PopupRow> {
        let inking = &self.doc_screen.inking;
        let drawing = inking.tool.get() == Tool::Draw;
        let pens = PENS.iter().map(|pen| choice(&self.text.t(pen.label), Act::DocPen, pen.id, drawing && inking.pen.get().id == pen.id));
        let widths = WIDTHS.iter().map(|width| choice(&format!("{width} px"), Act::DocPen, &format!("{WIDTH}{width}"), inking.width.get().to_string() == *width));
        let last = self.doc_lines(&[Line::Rule, Line::Do("Thôi vẽ (Esc)", Act::DocPen, STOP), Line::Do("Xoá hết nét", Act::DocPen, CLEAR)]);
        pens.chain(self.doc_lines(&[Line::Title("Độ dày")])).chain(widths).chain(last).collect()
    }

    pub(super) fn doc_ink_act(&self, act: Act, value: &str) -> bool {
        let inking = &self.doc_screen.inking;
        match act {
            Act::DocPen => self.set_pen(value),
            Act::DocMarker if inking.is_marking() => inking.tool.set(Tool::None),
            Act::DocMarker => PENS.iter().filter(|pen| pen.id == MARKER).for_each(|pen| inking.take(pen)),
            Act::DocEraser => inking.tool.set(if inking.is_rubbing() { Tool::None } else { Tool::Rub }),
            _ => return false,
        }
        self.show_writing();
        true
    }

    fn set_pen(&self, value: &str) {
        let inking = &self.doc_screen.inking;
        if let Some(pen) = PENS.iter().find(|pen| pen.id == value) {
            return inking.take(pen);
        }
        match value {
            STOP => return inking.tool.set(Tool::None),
            CLEAR => return self.change_ink(Document::clear_ink),
            _ => {}
        }
        if let Some(width) = value.strip_prefix(WIDTH).and_then(|width| width.parse().ok()) {
            inking.width.set(width);
        } else {
            inking.color.replace(value.to_owned());
        }
        inking.tool.set(Tool::Draw);
    }

    fn change_ink(&self, work: impl FnOnce(&mut Document)) {
        self.with_writing(|writing| work(&mut writing.document));
        self.touched();
    }

    pub(super) fn stop_inking(&self) {
        self.doc_screen.inking.tool.set(Tool::None);
        self.show_writing();
    }

    pub(super) fn ink_pointer(&self, step: PointerStep) -> bool {
        let inking = &self.doc_screen.inking;
        if !inking.is_on() || step == PointerStep::Context {
            return false;
        }
        match step {
            PointerStep::Press => inking.is_down.set(true),
            PointerStep::Release => {
                if inking.is_down.replace(false) {
                    self.finish_ink();
                }
                return true;
            }
            _ => {}
        }
        if inking.is_down.get() {
            self.ink_here();
        }
        true
    }

    fn ink_here(&self) {
        let at = self.place_in_doc();
        let inking = &self.doc_screen.inking;
        self.with_writing(|writing| if inking.is_rubbing() { writing.view.rub(at) } else { writing.view.draw(&inking.stroke(), at) });
        self.paint_soon();
    }

    fn finish_ink(&self) {
        let Some((drawn, rubbed)) = self.with_writing(|writing| (writing.view.take_drawn(), writing.view.take_rubbed())) else { return };
        if let Some(stroke) = drawn {
            self.change_ink(|document| document.add_stroke(&stroke));
        }
        if !rubbed.is_empty() {
            self.change_ink(|document| document.drop_strokes(&rubbed));
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{stored, writing};
    use crate::{Act, PointerStep, Popup};
    use office_doc::Document;
    use slint::Model;

    fn strokes(document: &Document) -> usize {
        document.page().json("ink").and_then(|ink| ink.as_array().map(Vec::len)).unwrap_or_default()
    }

    #[test]
    fn strokes_are_drawn_rubbed_out_undone_and_saved() {
        let (bench, id) = writing();
        let drag = |y: f32| {
            for (step, x) in [(PointerStep::Press, 200.0), (PointerStep::Drag, 260.0), (PointerStep::Drag, 320.0), (PointerStep::Release, 320.0)] {
                bench.app.doc_pointer(step, (x, y), false, false);
            }
        };
        let count = || bench.app.with_writing(|writing| strokes(&writing.document)).unwrap();
        bench.app.fill_popup(Popup::Pens);
        assert!(bench.app.editor().get_rows().row_count() > 16);
        bench.act(Act::DocPen, "pen-red");
        bench.act(Act::DocPen, "width-8");
        drag(300.0);
        bench.act(Act::DocMarker, "");
        assert!(bench.app.editor().get_tools().marker);
        drag(400.0);
        assert_eq!(count(), 2);
        bench.act(Act::DocEraser, "");
        drag(300.0);
        assert_eq!(count(), 1);
        bench.act(Act::Undo, "");
        assert_eq!(count(), 2);
        bench.app.stop_inking();
        drag(350.0);
        bench.act(Act::Save, "");
        let ink = stored(&bench, &id).page().json("ink").unwrap();
        assert_eq!((&ink[0]["color"], &ink[0]["width"], &ink[1]["kind"], ink.as_array().unwrap().len()), (&"#dc2626".into(), &8.0.into(), &"highlighter".into(), 2));
    }
}
