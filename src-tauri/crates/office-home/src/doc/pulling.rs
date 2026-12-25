use crate::app::App;
use office_doc::Grip;
use office_paint::Rect;
use serde_json::{json, Value};

const LEAST_MOVE: f32 = 3.0;

#[derive(Clone, Copy)]
pub(super) struct Pull {
    from: (f32, f32),
    area: Rect,
    grip: Option<Grip>,
    begun: bool,
}

impl Pull {
    fn moved(&self, to: (f32, f32)) -> (f32, f32) {
        (to.0 - self.from.0, to.1 - self.from.1)
    }
}

impl App {
    pub(super) fn grab_grip(&self) -> bool {
        if self.docs().get_reading() {
            return false;
        }
        let at = self.place_in_doc();
        let pull = self.with_writing(|writing| {
            let grip = writing.view.grip_at(&writing.document, at)?;
            Some(Pull { from: at, area: writing.view.picked_area(&writing.document)?, grip: Some(grip), begun: false })
        });
        let pull = pull.flatten();
        self.doc_screen.pull.set(pull);
        pull.is_some()
    }

    pub(super) fn grab_picture(&self) -> bool {
        if self.doc_picture_wrap().is_none() || self.docs().get_reading() {
            return false;
        }
        let at = self.place_in_doc();
        let area = self.with_writing(|writing| writing.view.picked_area(&writing.document)).flatten();
        let inside = |area: &Rect| (area.x..=area.right()).contains(&at.0) && (area.y..=area.bottom()).contains(&at.1);
        let pull = area.filter(inside).map(|area| Pull { from: at, area, grip: None, begun: false });
        self.doc_screen.pull.set(pull);
        pull.is_some()
    }

    pub(super) fn pull_picture(&self) -> bool {
        let Some(pull) = self.doc_screen.pull.get() else { return false };
        let (across, down) = pull.moved(self.place_in_doc());
        if !pull.begun && across.abs().max(down.abs()) < LEAST_MOVE {
            return true;
        }
        self.doc_screen.pull.set(Some(Pull { begun: true, ..pull }));
        self.look_at_doc(|writing, _| {
            let area = pull.area;
            let ghost = pull.grip.map_or(Rect::new(area.x + across, area.y + down, area.width, area.height), |grip| writing.view.pulled(area, grip, across));
            writing.view.set_ghost(Some(ghost));
        });
        true
    }

    pub(super) fn drop_picture(&self) -> bool {
        let Some(pull) = self.doc_screen.pull.take() else { return false };
        let (across, down) = pull.moved(self.place_in_doc());
        let width = self.with_writing(|writing| {
            writing.view.set_ghost(None);
            pull.grip.map(|grip| writing.view.pulled(pull.area, grip, across).width.round())
        });
        if !pull.begun {
            self.show_writing();
        } else if let Some(width) = width.flatten() {
            self.patch_doc_picture(json!({"width": format!("{width}px"), "height": null}));
        } else {
            let shifted = |key: &str, by: f32| (self.doc_picture_attr(key).as_ref().and_then(Value::as_f64).unwrap_or_default() + f64::from(by)).round();
            self.patch_doc_picture(json!({"offsetX": shifted("offsetX", across), "offsetY": shifted("offsetY", down)}));
        }
        true
    }
}
