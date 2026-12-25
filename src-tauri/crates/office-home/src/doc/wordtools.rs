use super::menus::STYLES;
use super::wordforms::FRAMES;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule, Title};
use crate::{Act, Popup, PopupRow};
use office_doc::{Autocorrect, ListKind, TextCase, ViewMode};
use serde_json::{json, Map, Value};

const CASES: [&str; 5] = ["sentence", "lower", "upper", "title", "toggle"];
const TURN: &str = "turn";
const NOTHING_CHOSEN: &str = "Hãy chọn đoạn chữ cần đổi kiểu";
const BULLETS: [(&str, &str); 7] = [("●  Chấm tròn", "disc"), ("○  Tròn rỗng", "circle"), ("■  Vuông", "square"), ("–  Gạch ngang", "–"), ("+  Dấu cộng", "+"), ("✓  Dấu tích", "✓"), ("»  Mũi tên", "»")];
const NUMBERS: [(&str, &str); 6] = [("1. 2. 3.", "decimal"), ("01. 02. 03.", "decimal-leading-zero"), ("a. b. c.", "lower-alpha"), ("A. B. C.", "upper-alpha"), ("i. ii. iii.", "lower-roman"), ("I. II. III.", "upper-roman")];
const LEVELS: [(&str, &str); 2] = [("1.  a.  i.  (đề cương)", "multi-outline"), ("1.  1.1.  1.1.1.  (văn bản pháp lý)", "multi-legal")];
const MOVES: &[Line] = &[Rule, Do("Xuống một cấp (Tab)", Act::DocText, "level=down"), Do("Lên một cấp (Shift+Tab)", Act::DocText, "level=up")];
const FRAME_FORM: &[Line] = &[Rule, Do("Viền và tô nền…", Act::DocText, "frame")];
const STYLE_TOOLS: &[Line] = &[
    Do("Cập nhật kiểu theo đoạn đang chọn", Act::DocText, "style-update"),
    Do("Tạo kiểu mới từ đoạn đang chọn…", Act::DocText, "style-new"),
    Rule,
    Do("Xoá định dạng thủ công", Act::ClearFormat, ""),
];
const HYPHENS: [(&str, &str); 2] = [("Không", "none"), ("Tự động", "auto")];
const HYPHEN_TOOLS: &[Line] = &[Do("Thủ công: đặt điểm ngắt tại con trỏ", Act::DocText, "hyphen-here"), Rule, Do("Tuỳ chọn ngắt từ…", Act::DocText, "hyphens")];
const LANGUAGES: [(&str, &str); 6] = [("Tiếng Việt", "vi"), ("Tiếng Anh", "en"), ("Tiếng Pháp", "fr"), ("Tiếng Trung", "zh"), ("Tiếng Nhật", "ja"), ("Tiếng Hàn", "ko")];
const NO_PROOF: &[Line] = &[Rule, Do("Không kiểm tra chính tả đoạn này", Act::ParagraphSetting, "noProof=!")];
const KEEP: &[Line] = &[Do("Giữ với đoạn sau", Act::ParagraphSetting, "keepNext=!"), Do("Sang trang trước đoạn", Act::ParagraphSetting, "pageBreakBefore=!")];
const VIEWS: [(&str, &str, ViewMode); 3] = [("Bố cục in", "pages", ViewMode::Pages), ("Bố cục web", "web", ViewMode::Web), ("Bản nháp", "draft", ViewMode::Draft)];
pub(super) const WORD_POPUPS: [Popup; 12] =
    [Popup::Bullets, Popup::Numbers, Popup::DocCase, Popup::DocLevels, Popup::DocBorders, Popup::DocShade, Popup::DocStyles, Popup::DocHyphens, Popup::DocLanguages, Popup::DocViews, Popup::DocKeep, Popup::DocShortcuts];
const FRAME_INK: &str = "#334155";

impl App {
    pub(crate) fn use_autocorrect(&self, rules: Autocorrect) {
        let words = self.doc_screen.rules.take().words;
        self.doc_screen.rules.replace(Autocorrect { words, ..rules });
    }

    pub(super) fn doc_words_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::DocText => self.doc_text_act(value),
            Act::DocShade => self.change_doc(|document| document.set_text_shade(Some(value).filter(|color| !color.is_empty()))),
            Act::DocView => self.show_doc_as(value),
            Act::DocSigns => self.look_at_doc(|writing, _| writing.view.show_signs(!writing.view.shows_signs())),
            _ => return false,
        }
        true
    }

    fn doc_text_act(&self, value: &str) {
        match value.split_once('=').unwrap_or((value, "")) {
            ("case", case) => self.change_doc_case(case),
            ("bullet", style) => self.change_doc(|document| document.set_list_style(ListKind::Bullet, style)),
            ("number", style) => self.change_doc(|document| document.set_list_style(ListKind::Numbered, style)),
            ("level", way) => self.change_level(way == "down"),
            ("border", sides) => self.put_frame(sides),
            ("hyphen", mode) => self.change_doc(|document| document.set_hyphens(mode)),
            ("style-drop", id) => self.change_doc(|document| document.drop_style(id)),
            ("hyphen-here", _) => self.change_doc(office_doc::Document::put_soft_hyphen),
            ("shortcuts", _) => self.show_shortcuts(),
            (form, _) => self.ask_words_form(form),
        }
    }

    fn change_doc_case(&self, name: &str) {
        let turn = self.doc_screen.case_turn.get();
        let at = CASES.iter().position(|case| *case == name).unwrap_or_default();
        let case = if name == TURN { TextCase::TURNS[turn % TextCase::TURNS.len()] } else { TextCase::ALL[at].0 };
        let mut changed = false;
        self.change_doc(|document| changed = document.change_case(case));
        if !changed {
            return self.fail(NOTHING_CHOSEN);
        }
        if name == TURN {
            self.doc_screen.case_turn.set(turn.wrapping_add(1));
        }
    }

    fn change_level(&self, deeper: bool) {
        let mut moved = false;
        self.change_doc(|document| moved = document.shift_list_level(deeper));
        if !moved {
            self.fail(if deeper { "Mục đầu danh sách không xuống cấp được" } else { "Đang ở cấp cao nhất" });
        }
    }

    fn put_frame(&self, sides: &str) {
        self.change_doc(|document| {
            let kept = |key: &str, usual: Value| Some(document.paragraph_setting(key)).filter(|now| !now.is_null()).unwrap_or(usual);
            let line = [("borderSides", json!(sides)), ("borderStyle", kept("borderStyle", json!("solid"))), ("borderColor", kept("borderColor", json!(FRAME_INK))), ("borderWidth", kept("borderWidth", json!(1)))];
            let wanted: Map<String, Value> = line.into_iter().map(|(key, value)| (key.to_owned(), if sides.is_empty() { Value::Null } else { value })).collect();
            document.set_paragraphs(&wanted);
        });
    }

    fn show_doc_as(&self, name: &str) {
        self.look_at_doc(|writing, _| {
            let mode = VIEWS.iter().find(|view| view.1 == name).map(|view| view.2);
            writing.view.set_mode(mode.unwrap_or(if name == "many" { ViewMode::Side } else { ViewMode::Pages }));
            if mode.is_none() {
                writing.fitted = false;
                let zoom = if name == "many" { writing.view.two_pages_zoom() } else { writing.view.whole_page_zoom() };
                writing.view.set_zoom(zoom);
            }
        });
        self.show_doc_tools();
    }

    fn marked(&self, choices: &[(&str, &str)], key: &str, now: &str) -> Vec<PopupRow> {
        choices.iter().map(|(label, id)| choice(&self.text.t(label), Act::DocText, &format!("{key}={id}"), *id == now)).collect()
    }

    fn language_rows(&self) -> Vec<PopupRow> {
        let now = self.page_text("language", "vi");
        let whole = LANGUAGES.map(|(label, id)| choice(&self.text.t(label), Act::PageSetting, &format!("language={id}"), id == now));
        let part = [("Theo ngôn ngữ tài liệu", "null")].into_iter().chain(LANGUAGES).map(|(label, id)| {
            let value = format!("proofLang={id}");
            choice(&self.text.t(label), Act::ParagraphSetting, &value, self.is_set(Act::ParagraphSetting, &value))
        });
        let mut rows = self.doc_lines(&[Title("Cả tài liệu")]);
        rows.extend(whole);
        rows.extend(self.doc_lines(&[Rule, Title("Đoạn đang chọn")]));
        rows.extend(part.chain(self.setting_rows(NO_PROOF)));
        rows
    }

    fn manage_rows(&self) -> Vec<PopupRow> {
        let (id, name, own) = self.style_now();
        let named = |pattern: &str| self.text.fill(pattern, &[&name]);
        let mut rows = vec![choice(&named("Sửa kiểu {0}…"), Act::DocText, "style-edit", false)];
        rows.extend(self.doc_lines(STYLE_TOOLS));
        if own {
            rows.push(choice(&named("Xoá kiểu {0}"), Act::DocText, &format!("style-drop={id}"), false));
        }
        rows
    }

    pub(super) fn style_now(&self) -> (String, String, bool) {
        let read = self.with_writing(|writing| {
            let id = writing.document.style_here();
            let own = writing.document.own_styles().into_iter().find(|style| style.0 == id);
            (id, own.map(|style| style.1))
        });
        let (id, own) = read.unwrap_or_default();
        let ready = || self.text.t(STYLES.iter().find(|style| style.0 == id).map_or(id.as_str(), |style| style.1));
        let name = own.clone().unwrap_or_else(ready);
        (id, name, own.is_some())
    }

    pub(super) fn words_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let list = self.with_writing(|writing| writing.document.list_style()).flatten().unwrap_or_default();
        match popup {
            Popup::DocCase => TextCase::ALL.iter().zip(CASES).map(|((_, label), id)| choice(&self.text.t(label), Act::DocText, &format!("case={id}"), false)).collect(),
            Popup::Bullets => self.marked(&BULLETS, "bullet", &list),
            Popup::Numbers => self.marked(&NUMBERS, "number", &list),
            Popup::DocLevels => [self.marked(&LEVELS, "number", &list), self.doc_lines(MOVES)].concat(),
            Popup::DocBorders => {
                let now = self.with_writing(|writing| writing.document.paragraph_setting("borderSides")).unwrap_or_default();
                [self.marked(&FRAMES, "border", now.as_str().unwrap_or_default()), self.doc_lines(FRAME_FORM)].concat()
            }
            Popup::DocShade => self.doc_lines(&[Do("Không tô nền", Act::DocShade, "")]),
            Popup::DocStyles => self.manage_rows(),
            Popup::DocHyphens => {
                let now = self.with_writing(|writing| writing.document.hyphens()).unwrap_or_default();
                [self.marked(&HYPHENS, "hyphen", &now), self.doc_lines(HYPHEN_TOOLS)].concat()
            }
            Popup::DocLanguages => self.language_rows(),
            Popup::DocKeep => self.setting_rows(KEEP),
            Popup::DocShortcuts => self.shortcut_rows(),
            _ => {
                let now = self.with_writing(|writing| writing.view.mode()).unwrap_or_default();
                VIEWS.iter().map(|(label, id, mode)| choice(&self.text.t(label), Act::DocView, id, now == *mode)).collect()
            }
        }
    }
}
