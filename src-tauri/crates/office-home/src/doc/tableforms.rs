use super::forms::{shown_cm, PER_CM};
use crate::app::App;
use crate::desk::menus::Line::{Do, Rule, Title};
use crate::desk::{text_field, Form};
use crate::{Act, PopupRow};
use office_doc::{Reach, TableShape, LEAST_COLUMN, LEAST_ROW, MOST_PAD};

const ALIGNS: [(&str, &str); 3] = [("Trái", "left"), ("Giữa", "center"), ("Phải", "right")];
const PLAIN_ROW: f64 = 28.0;
const MOST_SIZE: f64 = 2000.0;
const WIDTHS: std::ops::RangeInclusive<f64> = 10.0..=100.0;
const BAD_SIZE: &str = "Nhập số đo hợp lệ hoặc để trống.";

fn optional(text: &str) -> Option<Option<f64>> {
    let text = text.trim().replace(',', ".");
    if text.is_empty() { Some(None) } else { text.parse().ok().filter(|size: &f64| size.is_finite() && *size >= 0.0).map(Some) }
}

impl App {
    pub(super) fn table_size_rows(&self) -> Vec<PopupRow> {
        self.doc_lines(&[
            Do("Cỡ hàng và cột…", Act::DocTable, "size"),
            Do("Chia đều hàng", Act::DocTable, "even-rows"),
            Do("Chia đều cột", Act::DocTable, "even"),
            Do("Thuộc tính bảng…", Act::DocTable, "shape"),
            Rule,
            Title("Chọn"),
            Do("Chọn ô", Act::DocTable, "pick-cell"),
            Do("Chọn hàng", Act::DocTable, "pick-row"),
            Do("Chọn cột", Act::DocTable, "pick-column"),
            Do("Chọn cả bảng", Act::DocTable, "pick-table"),
        ])
    }

    pub(super) fn table_size_tool(&self, value: &str) -> bool {
        let reach = match value {
            "size" => {
                self.ask_table_size();
                return true;
            }
            "shape" => {
                self.ask_table_shape();
                return true;
            }
            "even-rows" => {
                self.even_table_rows();
                return true;
            }
            "pick-cell" => Reach::Cell,
            "pick-row" => Reach::Row,
            "pick-column" => Reach::Column,
            "pick-table" => Reach::Table,
            _ => return false,
        };
        self.look_at_doc(|writing, _| writing.document.pick_in_table(reach));
        true
    }

    fn even_table_rows(&self) {
        let height = self.with_writing(|writing| {
            let (block, rows) = writing.document.picked_rows()?;
            let tallest = writing.view.row_heights(block).get(rows)?.iter().copied().fold(0.0, f32::max);
            Some(f64::from(tallest)).filter(|height| *height > 0.0)
        });
        self.change_doc(|document| document.even_rows(height.flatten().unwrap_or(PLAIN_ROW)));
    }

    fn ask_table_size(&self) {
        let Some((height, width)) = self.with_writing(|writing| (writing.document.row_height(), writing.document.column_width())) else { return };
        let shown = |size: Option<f64>| size.map(shown_cm).unwrap_or_default();
        self.ask_form(Form {
            title: "Cỡ hàng và cột".into(),
            text: "Để trống thì hàng và cột tự giãn theo nội dung.".into(),
            agree: "Áp dụng",
            fields: vec![text_field("Chiều cao hàng (cm)", &shown(height)), text_field("Chiều rộng cột (cm)", &shown(width))],
            submit: Box::new(|app, fields| {
                let sizes = [optional(&fields[0].value), optional(&fields[1].value)].map(|size| size.map(|size| size.map(|size| size * PER_CM)));
                let [Some(height), Some(width)] = sizes else { return Err(app.text.t(BAD_SIZE)) };
                let fits = |size: Option<f64>, least: f64| size.is_none_or(|size| (least..=MOST_SIZE).contains(&size));
                if !fits(height, LEAST_ROW) || !fits(width, LEAST_COLUMN) {
                    return Err(app.text.fill("Hàng cao ít nhất {0} cm, cột rộng ít nhất {1} cm.", &[&shown_cm(LEAST_ROW), &shown_cm(LEAST_COLUMN)]));
                }
                Ok(Box::new(move |app| {
                    app.change_doc(|document| {
                        document.as_one(|document| {
                            document.set_row_height(height);
                            document.set_column_width(width);
                        });
                    });
                }))
            }),
        });
    }

    fn ask_table_shape(&self) {
        let Some(shape) = self.with_writing(|writing| writing.document.table_shape()).flatten() else { return };
        let width = shape.width.map(|width| width.to_string()).unwrap_or_default();
        self.ask_form(Form {
            title: "Thuộc tính bảng".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Chiều rộng bảng (% khổ trang, để trống = tự động)", &width), self.page_choice("Căn bảng trên trang", &ALIGNS, &shape.align), text_field("Lề trong ô (cm, để trống = mặc định)", &shape.pad.map(shown_cm).unwrap_or_default())],
            submit: Box::new(|app, fields| {
                let (Some(width), Some(pad)) = (optional(&fields[0].value), optional(&fields[2].value)) else { return Err(app.text.t(BAD_SIZE)) };
                let pad = pad.map(|pad| pad * PER_CM);
                if width.is_some_and(|width| !WIDTHS.contains(&width)) || pad.is_some_and(|pad| !(0.0..=MOST_PAD).contains(&pad)) {
                    return Err(app.text.fill("Bảng rộng từ 10 đến 100% khổ trang, lề trong ô từ 0 đến {0} cm.", &[&shown_cm(MOST_PAD)]));
                }
                let align = usize::try_from(fields[1].picked).ok().and_then(|at| ALIGNS.get(at)).map_or("left", |align| align.1);
                let shape = TableShape { width, align: align.to_owned(), pad };
                Ok(Box::new(move |app| app.change_doc(|document| document.set_table_shape(&shape))))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{submit, write, writing};
    use crate::Act;

    #[test]
    fn a_table_is_sized_and_its_rows_made_even() {
        let (bench, _) = writing();
        bench.act(Act::InsertTable, "3x2");
        write(&bench, "ô");
        bench.act(Act::DocTable, "size");
        submit(&bench, &["2", "3,5"]);
        let read = |key: &str| bench.app.with_writing(|writing| writing.document.blocks()[0].children().iter().map(|row| row.number(key)).collect::<Vec<_>>()).unwrap();
        assert_eq!(read("rowHeight"), [Some(76.0), None, None]);
        assert_eq!(bench.app.with_writing(|writing| writing.document.column_width()), Some(Some(132.0)));
        bench.act(Act::DocTable, "even-rows");
        assert_eq!(read("rowHeight"), [Some(76.0); 3]);
        bench.act(Act::DocTable, "shape");
        submit(&bench, &["50", "", "0,5"]);
        let table = bench.app.with_writing(|writing| writing.document.table_shape()).flatten().unwrap();
        assert_eq!((table.width, table.pad), (Some(50.0), Some(19.0)));
        bench.act(Act::DocTable, "pick-column");
        bench.act(Act::DocTable, "size");
        submit(&bench, &["", ""]);
        assert_eq!(read("rowHeight"), [None; 3]);
    }
}
