use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{Do, Rule, Title};
use crate::{Act, PopupRow};
use office_doc::{Document, Fitting};
use serde_json::Value;

type Choices = [(&'static str, &'static str)];

const STYLES: [(&str, &str); 8] = [
    ("Lưới", "grid"),
    ("Không viền", "plain"),
    ("Chỉ kẻ ngang", "lines"),
    ("Sọc hàng", "striped"),
    ("Tiêu đề xanh", "blue"),
    ("Tiêu đề tối", "dark"),
    ("Tiêu đề lục", "green"),
    ("Báo cáo", "report"),
];
const BORDERS: [(&str, &str); 6] = [
    ("Theo kiểu bảng", ""),
    ("Viền đủ bốn phía", "all"),
    ("Không viền", "none"),
    ("Chỉ viền dưới", "bottom"),
    ("Chỉ viền trên", "top"),
    ("Chỉ viền hai bên", "sides"),
];
const HEIGHTS: [(&str, &str); 3] = [("Trên", "top"), ("Giữa", "middle"), ("Dưới", "bottom")];
const DIRECTIONS: [(&str, &str); 3] = [("Ngang", ""), ("Dọc, trên xuống dưới", "vertical-rl"), ("Dọc, dưới lên trên", "vertical-lr")];
const STYLE: &str = "tableStyle";
const NO_MERGE: &str = "Kéo chuột chọn từ hai ô trở lên rồi mới gộp.";
const NO_SPLIT: &str = "Đặt con trỏ trong một ô đã gộp rồi mới tách.";
const NO_PARTING: &str = "Đặt con trỏ ở hàng thứ hai trở đi để tách bảng";

fn apply(document: &mut Document, value: &str) {
    match value {
        "header-row" => document.toggle_header(true),
        "header-column" => document.toggle_header(false),
        "repeat" => document.toggle_repeat(),
        "even" => document.even_columns(),
        "fit-contents" => document.fit_table(Fitting::Contents),
        "fit-window" => document.fit_table(Fitting::Window),
        _ => {
            let Some((key, word)) = value.split_once('=') else { return };
            let word = if word.is_empty() { Value::Null } else { word.into() };
            if key == STYLE { document.set_table(key, &word) } else { document.set_cells(key, &word) }
        }
    }
}

impl App {
    fn table_choices(&self, key: &str, choices: &Choices, now: &str) -> Vec<PopupRow> {
        choices.iter().map(|(label, id)| choice(&self.text.t(label), Act::DocTable, &format!("{key}={id}"), *id == now)).collect()
    }

    pub(super) fn table_look_rows(&self) -> Vec<PopupRow> {
        let Some(state) = self.with_writing(|writing| writing.document.table_state()).flatten() else { return Vec::new() };
        let toggle = |label: &str, value: &str, on: bool| choice(&self.text.t(label), Act::DocTable, value, on);
        let title = |label: &'static str| self.doc_lines(&[Title(label)]);
        [
            title("Mẫu bảng"),
            self.table_choices(STYLE, &STYLES, &state.style),
            vec![toggle("Hàng tiêu đề", "header-row", state.header_row), toggle("Cột tiêu đề", "header-column", state.header_column), toggle("Lặp hàng tiêu đề", "repeat", state.repeats)],
            title("Viền ô"),
            self.table_choices("cellBorders", &BORDERS, &state.borders),
            title("Căn dọc trong ô"),
            self.table_choices("vAlign", &HEIGHTS, &state.align),
            title("Hướng chữ trong ô"),
            self.table_choices("textDirection", &DIRECTIONS, &state.direction),
        ]
        .concat()
    }

    pub(super) fn merging_rows(&self) -> Vec<PopupRow> {
        self.doc_lines(&[
            Do("Gộp ô", Act::DocTable, "merge"),
            Do("Tách ô", Act::DocTable, "split"),
            Do("Tách bảng", Act::DocTable, "part"),
            Rule,
            Do("Chia đều cột", Act::DocTable, "even"),
            Do("Tự khớp theo nội dung", Act::DocTable, "fit-contents"),
            Do("Tự khớp theo khổ trang", Act::DocTable, "fit-window"),
        ])
    }

    pub(super) fn doc_table_tool(&self, value: &str) {
        let (work, refusal): (fn(&mut Document) -> bool, _) = match value {
            "merge" => (Document::merge_cells, NO_MERGE),
            "split" => (Document::split_cell, NO_SPLIT),
            "part" => (Document::split_table, NO_PARTING),
            _ => return self.change_doc(|document| apply(document, value)),
        };
        let mut done = false;
        self.change_doc(|document| done = work(document));
        if !done {
            self.fail(refusal);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{stored, writing};
    use crate::{Act, Popup};
    use office_doc::{Position, Selection};
    use slint::Model;

    #[test]
    fn the_table_menus_style_merge_and_part_a_table() {
        let (bench, id) = writing();
        bench.act(Act::InsertTable, "3x3");
        bench.app.fill_popup(Popup::TableLook);
        assert!(bench.app.editor().get_rows().iter().filter(|row| row.on).count() >= 4);
        for value in ["tableStyle=dark", "vAlign=middle", "cellBorders=all", "header-column", "repeat"] {
            bench.act(Act::DocTable, value);
        }
        bench.act(Act::DocTable, "merge");
        bench.app.change_doc(|document| {
            let table = document.selection().head.path[0];
            let at = |row: usize, cell: usize| Position::new(vec![table, row, cell, 0], 0);
            document.select(Selection { anchor: at(1, 1), head: at(2, 2) });
        });
        bench.act(Act::DocTable, "merge");
        bench.act(Act::DocTable, "part");
        bench.act(Act::Save, "");
        let kept = stored(&bench, &id);
        let tables: Vec<_> = kept.blocks().iter().filter(|node| node.kind == office_doc::Kind::Table).collect();
        assert_eq!((tables.len(), tables[0].word("tableStyle").as_deref(), tables[1].children()[0].children()[1].number("colspan")), (2, Some("dark"), Some(2.0)));
    }
}
