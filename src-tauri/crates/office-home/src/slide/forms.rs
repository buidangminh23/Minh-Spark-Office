use crate::app::App;
use crate::desk::{text_field, Form};
use crate::Act;
use office_slide::{Aspect, ElementChange, Frame, Grouping, SLIDE_HEIGHT};

const SLIDE_HEIGHT_CM: f64 = 19.05;
const WHOLE: f64 = 100.0;
const SMALLEST: f64 = 0.1;
const LARGEST_CM: f64 = 200.0;

fn width_cm(aspect: Aspect) -> f64 {
    f64::from(aspect.width()) / f64::from(SLIDE_HEIGHT) * SLIDE_HEIGHT_CM
}

fn shown(value: f64) -> String {
    super::menus::short((value * WHOLE).round() / WHOLE)
}

pub(super) fn typed(value: &str) -> Option<f64> {
    value.trim().replace(',', ".").parse::<f64>().ok().filter(|value| value.is_finite() && value.abs() <= LARGEST_CM * 2.0)
}

impl App {
    pub(super) fn form_act(&self, act: Act) -> bool {
        if act == Act::Placement {
            self.ask_placement();
        }
        act == Act::Placement
    }

    fn ask_placement(&self) {
        let picked = self.with_deck(|deck| {
            let width = width_cm(deck.document.aspect());
            deck.picked().first().map(|element| (deck.view.slide(), element.id.clone(), element.frame(), element.rotation(), width))
        });
        let Some(Some((slide, id, frame, rotation, wide))) = picked else { return self.tell("Chọn một đối tượng trên trang chiếu trước.") };
        let (across, down) = (wide / WHOLE, SLIDE_HEIGHT_CM / WHOLE);
        self.ask_form(Form {
            title: "Kích thước và vị trí".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                text_field("Rộng (cm)", &shown(frame.width * across)),
                text_field("Cao (cm)", &shown(frame.height * down)),
                text_field("Cách mép trái (cm)", &shown(frame.x * across)),
                text_field("Cách mép trên (cm)", &shown(frame.y * down)),
                text_field("Xoay (độ)", &shown(rotation)),
            ],
            submit: Box::new(move |app, fields| {
                let values: Vec<f64> = fields.iter().filter_map(|field| typed(&field.value)).collect();
                let [width, height, x, y, turn] = values[..] else { return Err(app.text.t("Nhập số vào mọi ô, ví dụ 12,5.")) };
                if width < SMALLEST || height < 0.0 || width > LARGEST_CM || height > LARGEST_CM {
                    return Err(app.text.t("Chiều rộng và chiều cao phải từ 0,1 đến 200 cm."));
                }
                let wanted = Frame { x: x / across, y: y / down, width: width / across, height: height / down };
                let id = id.clone();
                Ok(Box::new(move |app| {
                    app.change_deck(|deck, _| {
                        deck.document.set_frame(Grouping::Alone, slide, &id, wanted)?;
                        if (turn - rotation).abs() > f64::EPSILON {
                            deck.document.change(slide, std::slice::from_ref(&id), &ElementChange::Rotation(turn))?;
                        }
                        deck.document.close_group();
                        Ok(())
                    });
                }))
            }),
        });
    }
}
