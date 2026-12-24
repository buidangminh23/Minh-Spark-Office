use crate::app::App;
use office_doc::{Document, Format, MarkKind};

const TOGGLES: [MarkKind; 6] = [MarkKind::Bold, MarkKind::Italic, MarkKind::Underline, MarkKind::Strike, MarkKind::Subscript, MarkKind::Superscript];

fn brush_over(document: &mut Document, brush: &Format) {
    document.as_one(|document| {
        document.clear_format();
        for kind in TOGGLES.into_iter().filter(|kind| brush.has(*kind)) {
            document.toggle(kind);
        }
        document.set_font(brush.font().as_deref());
        document.set_font_size(brush.size());
        document.set_color(brush.color().as_deref());
        document.set_highlight(brush.marks.attr(MarkKind::Highlight, "color").as_deref());
        if let Some(align) = brush.align {
            document.set_align(align);
        }
        document.set_line_height(brush.line_height);
    });
}

impl App {
    pub(super) fn pick_brush(&self) {
        let brush = if self.is_brushing() { None } else { self.with_writing(|writing| writing.document.format()).flatten() };
        self.doc_screen.brush.replace(brush);
        self.show_writing();
    }

    pub(super) fn is_brushing(&self) -> bool {
        self.doc_screen.brush.borrow().is_some()
    }

    pub(super) fn use_brush(&self) {
        if self.with_writing(|writing| writing.document.selection().is_empty()).unwrap_or(true) {
            return;
        }
        let brush = self.doc_screen.brush.take();
        if let Some(brush) = brush {
            self.change_doc(|document| brush_over(document, &brush));
        }
    }
}
