use super::{Writing, FACTS};
use crate::app::App;
use crate::desk::EDIT_FAILED;
use chrono::Local;
use office_doc::format_date;
use serde_json::{json, Value};

const REMOVE: &str = "remove";
const PLAIN: Line = Line { words: "", size: 0, color: "", bold: false, italic: false, align: "left", before: 0, after: 0, shading: "" };

#[derive(Clone, Copy)]
struct Line {
    words: &'static str,
    size: u8,
    color: &'static str,
    bold: bool,
    italic: bool,
    align: &'static str,
    before: u16,
    after: u16,
    shading: &'static str,
}

pub(super) struct Cover {
    pub id: &'static str,
    pub name: &'static str,
    lines: &'static [Line],
}

pub(super) const COVERS: [Cover; 6] = [
    Cover {
        id: "formal",
        name: "Trang trọng",
        lines: &[
            Line { words: "TÊN ĐƠN VỊ", size: 12, color: "#586071", align: "center", before: 96, ..PLAIN },
            Line { words: "{title}", size: 32, bold: true, color: "#1f3864", align: "center", before: 96, after: 12, ..PLAIN },
            Line { words: "Phụ đề hoặc mô tả ngắn của tài liệu", size: 14, color: "#586071", align: "center", after: 180, ..PLAIN },
            Line { words: "Người lập: {author}", size: 12, align: "center", ..PLAIN },
            Line { words: "{date}", size: 12, italic: true, align: "center", ..PLAIN },
        ],
    },
    Cover {
        id: "admin",
        name: "Hành chính Việt Nam",
        lines: &[
            Line { words: "CỘNG HOÀ XÃ HỘI CHỦ NGHĨA VIỆT NAM", size: 13, bold: true, align: "center", ..PLAIN },
            Line { words: "Độc lập - Tự do - Hạnh phúc", size: 13, bold: true, align: "center", after: 150, ..PLAIN },
            Line { words: "{TITLE}", size: 22, bold: true, align: "center", after: 200, ..PLAIN },
            Line { words: "Hà Nội, {date}", size: 13, italic: true, align: "center", ..PLAIN },
        ],
    },
    Cover {
        id: "banner",
        name: "Khối màu",
        lines: &[
            Line { shading: "#2b579a", before: 60, ..PLAIN },
            Line { words: "{title}", size: 34, bold: true, color: "#ffffff", shading: "#2b579a", ..PLAIN },
            Line { words: "Phụ đề của tài liệu", size: 15, color: "#dbe6fb", shading: "#2b579a", ..PLAIN },
            Line { shading: "#2b579a", after: 220, ..PLAIN },
            Line { words: "{author}", size: 13, bold: true, color: "#2b579a", ..PLAIN },
            Line { words: "{date}", size: 12, color: "#586071", ..PLAIN },
        ],
    },
    Cover {
        id: "modern",
        name: "Hiện đại",
        lines: &[
            Line { words: "{date}", size: 12, color: "#0f766e", bold: true, before: 150, after: 12, ..PLAIN },
            Line { words: "{title}", size: 40, color: "#0f172a", after: 12, ..PLAIN },
            Line { words: "Mô tả ngắn về nội dung và phạm vi tài liệu", size: 14, color: "#64748b", after: 240, ..PLAIN },
            Line { words: "{author}", size: 13, color: "#0f766e", ..PLAIN },
        ],
    },
    Cover {
        id: "report",
        name: "Báo cáo",
        lines: &[
            Line { words: "BÁO CÁO", size: 13, bold: true, color: "#b45309", align: "right", before: 60, after: 96, ..PLAIN },
            Line { words: "{title}", size: 30, bold: true, color: "#78350f", align: "right", after: 12, ..PLAIN },
            Line { words: "Kỳ báo cáo, phạm vi, đơn vị thực hiện", size: 13, color: "#78716c", align: "right", after: 240, ..PLAIN },
            Line { words: "{author} · {date}", size: 12, align: "right", ..PLAIN },
        ],
    },
    Cover {
        id: "minimal",
        name: "Tối giản",
        lines: &[
            Line { words: "{title}", size: 28, color: "#111827", before: 240, after: 6, ..PLAIN },
            Line { words: "{author} · {date}", size: 11, color: "#6b7280", ..PLAIN },
        ],
    },
];

struct Facing {
    title: String,
    author: String,
    date: String,
}

impl Facing {
    fn fill(&self, words: &str) -> String {
        [("{title}", self.title.as_str()), ("{TITLE}", &self.title.to_uppercase()), ("{author}", &self.author), ("{date}", &self.date)].into_iter().fold(words.to_owned(), |words, (key, value)| words.replace(key, value))
    }

    fn paragraph(&self, line: &Line) -> Value {
        let or_null = |amount: u16| if amount == 0 && line.shading.is_empty() { Value::Null } else { amount.into() };
        let mut look = json!({});
        if line.size > 0 {
            look["fontSize"] = format!("{}pt", line.size).into();
        }
        if !line.color.is_empty() {
            look["color"] = line.color.into();
        }
        let mut marks = vec![json!({ "type": "textStyle", "attrs": look })];
        marks.extend(line.bold.then(|| json!({ "type": "bold" })));
        marks.extend(line.italic.then(|| json!({ "type": "italic" })));
        let shading = if line.shading.is_empty() { Value::Null } else { line.shading.into() };
        let attrs = json!({ "cover": true, "textAlign": line.align, "spaceBefore": or_null(line.before), "spaceAfter": or_null(line.after), "shading": shading });
        let content = if line.words.is_empty() { json!([]) } else { json!([{ "type": "text", "text": self.fill(line.words), "marks": marks }]) };
        json!({ "type": "paragraph", "attrs": attrs, "content": content })
    }
}

impl App {
    fn facing(&self) -> Facing {
        let title = self.with_tab(|tab| tab.meta.name.clone()).unwrap_or_default();
        let author = self.with_writing(|writing| writing.document.page().json("properties").and_then(|known| known["author"].as_str().map(str::to_owned))).flatten();
        Facing {
            title: title.strip_suffix(FACTS.ending).unwrap_or(&title).to_owned(),
            author: author.filter(|name| !name.trim().is_empty()).or_else(|| self.core.session().map(|session| session.display_name).filter(|name| !name.is_empty())).unwrap_or_else(|| self.text.t("Tác giả")),
            date: format_date("long", &Local::now()),
        }
    }

    pub(super) fn change_cover(&self, value: &str) {
        if value == REMOVE {
            if !self.with_writing(|writing| writing.document.has_cover()).unwrap_or_default() {
                return self.fail("Tài liệu chưa có trang bìa dựng sẵn");
            }
            return self.change_doc(|document| {
                document.remove_cover();
            });
        }
        let Some(cover) = COVERS.iter().find(|cover| cover.id == value) else { return };
        let facing = self.facing();
        let content = json!({ "kind": "doc", "json": { "type": "doc", "content": cover.lines.iter().map(|line| facing.paragraph(line)).collect::<Vec<_>>() } });
        match Writing::open(content.to_string().as_bytes()) {
            Ok(Some(ready)) => self.change_doc(|document| document.put_cover(&ready.document)),
            Ok(None) | Err(_) => self.fail(EDIT_FAILED),
        }
    }
}
