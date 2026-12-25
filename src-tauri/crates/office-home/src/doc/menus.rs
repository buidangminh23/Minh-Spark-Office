use super::format::{style_id, style_name};
use crate::app::App;
use crate::desk::menus::Line::{Do, Rule, Title};
use crate::desk::menus::{choice, Line, Menu, COLORS};
use super::covers::COVERS;
use super::readytables::READY;
use super::templates::TEMPLATES;
use super::wordtools::WORD_POPUPS;
use crate::sheet::FONTS;
use crate::{Act, Popup, PopupRow};

pub(super) const SIZES: [&str; 19] = ["8", "9", "10", "11", "12", "13", "14", "15", "16", "18", "20", "22", "24", "26", "28", "36", "48", "60", "72"];
pub(super) const STYLES: [(&str, &str); 11] = [
    ("normal", "Nội dung"),
    ("title", "Tiêu đề tài liệu"),
    ("subtitle", "Phụ đề"),
    ("h1", "Đề mục 1"),
    ("h2", "Đề mục 2"),
    ("h3", "Đề mục 3"),
    ("h4", "Đề mục 4"),
    ("h5", "Đề mục 5"),
    ("h6", "Đề mục 6"),
    ("quote", "Trích dẫn"),
    ("code", "Mã nguồn"),
];
const LINE_HEIGHTS: [&str; 6] = ["1", "1.15", "1.5", "2", "2.5", "3"];
const ZOOMS: [&str; 6] = ["50", "75", "100", "125", "150", "200"];
const TABLES: [&str; 6] = ["2x2", "3x3", "3x5", "4x4", "5x3", "5x5"];
pub(super) const PAPERS: [(&str, &str); 10] = [
    ("A4", "A4 (21 × 29,7 cm)"),
    ("A3", "A3 (29,7 × 42 cm)"),
    ("A5", "A5 (14,8 × 21 cm)"),
    ("A6", "A6 (10,5 × 14,8 cm)"),
    ("B5", "B5 (17,6 × 25 cm)"),
    ("Letter", "Letter (21,59 × 27,94 cm)"),
    ("Legal", "Legal (21,59 × 35,56 cm)"),
    ("Executive", "Executive (18,42 × 26,67 cm)"),
    ("Tabloid", "Tabloid (27,94 × 43,18 cm)"),
    ("F4", "F4 (21 × 33 cm)"),
];
pub(super) const MARGINS: [(&str, [f64; 4]); 5] = [
    ("Bình thường: 2,54 cm mọi phía", [96.0, 96.0, 96.0, 96.0]),
    ("Hành chính: trái 3, phải 1,5 cm", [76.0, 57.0, 76.0, 113.0]),
    ("Hẹp: 1,27 cm mọi phía", [48.0, 48.0, 48.0, 48.0]),
    ("Vừa: trái phải 1,91 cm", [96.0, 72.0, 96.0, 72.0]),
    ("Rộng: trái phải 5,08 cm", [96.0, 192.0, 96.0, 192.0]),
];
pub(super) const MIRRORED: &str = "mirrored";
pub(super) const MIRRORED_MARGINS: [f64; 4] = [96.0, 96.0, 96.0, 120.0];

const SPACINGS: &[Line] = &[
    Rule,
    Do("Thêm khoảng trước đoạn", Act::Spacing, "before"),
    Do("Bỏ khoảng trước đoạn", Act::Spacing, "no-before"),
    Do("Thêm khoảng sau đoạn", Act::Spacing, "after"),
    Do("Bỏ khoảng sau đoạn", Act::Spacing, "no-after"),
    Do("Giãn dòng và đoạn theo kiểu", Act::Spacing, ""),
];
const CLIPS: &[Line] = &[Do("Cắt", Act::Cut, ""), Do("Sao chép", Act::Copy, ""), Do("Dán", Act::Paste, ""), Do("Dán chỉ lấy chữ", Act::PasteValues, ""), Rule];
const ON_TEXT: &[Line] = &[Do("Chèn liên kết…", Act::Link, ""), Do("Gỡ liên kết", Act::Unlink, ""), Rule, Do("Xoá định dạng", Act::ClearFormat, ""), Do("Chọn hết", Act::SelectAll, ""), Rule, Do("Từ đồng nghĩa…", Act::DocForm, "synonyms"), Do("Lưu thành khối dựng sẵn…", Act::DocPart, "save")];
const ON_TABLE: &[Line] = &[
    Do("Chèn hàng phía trên", Act::InsertRow, "above"),
    Do("Chèn hàng phía dưới", Act::InsertRow, "below"),
    Do("Chèn cột bên trái", Act::InsertColumn, "left"),
    Do("Chèn cột bên phải", Act::InsertColumn, "right"),
    Rule,
    Do("Xoá hàng", Act::DeleteRow, ""),
    Do("Xoá cột", Act::DeleteColumn, ""),
    Do("Xoá bảng", Act::DeleteTable, ""),
    Rule,
    Do("Gộp ô", Act::DocTable, "merge"),
    Do("Tách ô", Act::DocTable, "split"),
];
const EXPORTS: &[Line] = &[
    Title("Word và văn phòng"),
    Do("Word (.docx)", Act::ExportOffice, ""),
    Do("Mẫu Word (.dotx)", Act::ExportFile, "dotx"),
    Do("Word 97-2003 (.doc)", Act::ExportFile, "doc"),
    Do("Word XML (.xml)", Act::ExportFile, "xml"),
    Do("OpenDocument (.odt)", Act::ExportFile, "odt"),
    Do("Rich Text (.rtf)", Act::ExportFile, "rtf"),
    Title("PDF và bản in"),
    Do("PDF (.pdf)", Act::ExportPdf, ""),
    Do("XPS (.xps)", Act::ExportFile, "xps"),
    Title("Trang web"),
    Do("Trang web (.html)", Act::ExportFile, "html"),
    Do("Trang web một tệp (.mht)", Act::ExportFile, "mht"),
    Do("Trang web kèm ảnh (.zip)", Act::ExportFile, "web-zip"),
    Title("Văn bản và mã nguồn"),
    Do("Markdown (.md)", Act::ExportFile, "md"),
    Do("Văn bản thuần (.txt)", Act::ExportFile, "txt"),
    Do("LaTeX (.tex)", Act::ExportFile, "tex"),
    Title("Sách và trình chiếu"),
    Do("Sách điện tử (.epub)", Act::ExportFile, "epub"),
    Do("PowerPoint (.pptx)", Act::ExportFile, "pptx"),
    Do("Trình chiếu web (.html)", Act::ExportFile, "slides-html"),
    Title("Bảng dữ liệu"),
    Do("Excel (.xlsx)", Act::ExportFile, "xlsx"),
    Do("CSV (.csv)", Act::ExportFile, "csv"),
    Title("Ảnh từng trang"),
    Do("Ảnh PNG (.png)", Act::ExportFile, "png"),
    Do("Ảnh JPEG (.jpg)", Act::ExportFile, "jpg"),
    Do("Ảnh WebP (.webp)", Act::ExportFile, "webp"),
    Rule,
    Do("Tải tất cả định dạng (.zip)", Act::ExportFile, "all"),
];
const MORE_TABLES: &[Line] = &[Do("Số hàng, số cột khác…", Act::InsertTable, ""), Rule, Do("Chuyển chữ đã chọn thành bảng", Act::DocFile, "text-table"), Do("Từ tệp Excel, CSV…", Act::DocFile, "sheet")];
const FILES: &[Line] = &[Do("Chèn nội dung từ tệp…", Act::DocFile, "insert"), Do("Ghép tệp vào cuối tài liệu…", Act::DocFile, "merge"), Rule, Do("Tách tài liệu theo đề mục…", Act::DocFile, "split"), Rule, Do("Đính kèm tệp vào tài liệu…", Act::DocFile, "attach")];
const PASTES: &[Line] = &[Do("Dán giữ định dạng", Act::Paste, ""), Do("Dán chỉ lấy chữ", Act::PasteValues, "")];

impl App {
    pub(super) fn doc_lines(&self, lines: &[Line]) -> Vec<PopupRow> {
        lines.iter().map(|line| self.line_row(line, "")).collect()
    }

    fn style_rows(&self) -> Vec<PopupRow> {
        let now = self.with_writing(|writing| writing.document.format().map(|format| style_id(&format))).flatten().unwrap_or_default();
        let own = self.with_writing(|writing| writing.document.own_styles()).unwrap_or_default();
        let ready = STYLES.iter().map(|(id, name)| choice(&self.text.t(name), Act::BlockStyle, id, now == *id));
        ready.chain(own.iter().map(|(id, name)| choice(name, Act::BlockStyle, id, now == *id))).collect()
    }

    fn paper_rows(&self) -> Vec<PopupRow> {
        let now = self.with_writing(|writing| writing.document.page().text("size")).flatten().unwrap_or_default();
        PAPERS.iter().map(|(id, name)| choice(&self.text.t(name), Act::PaperSize, id, now == *id)).collect()
    }

    fn table_rows(&self) -> Vec<PopupRow> {
        let named = |size: &&str| {
            let (rows, columns) = size.split_once('x').unwrap_or_default();
            choice(&self.text.fill("{0} hàng × {1} cột", &[rows, columns]), Act::InsertTable, size, false)
        };
        TABLES.iter().map(named).chain(self.doc_lines(MORE_TABLES)).chain(self.doc_lines(READY)).collect()
    }

    fn margin_rows(&self) -> Vec<PopupRow> {
        let ready = MARGINS.iter().zip(0..).map(|((label, _), index)| choice(&self.text.t(label), Act::Margins, &index.to_string(), false));
        let mirrored = self.page_setting("mirrorMargins") == true;
        ready.chain([choice(&self.text.t("Đối xứng: trong 3,18, ngoài 2,54 cm"), Act::Margins, MIRRORED, mirrored), choice(&self.text.t("Lề tuỳ chỉnh…"), Act::Margins, "", false)]).collect()
    }

    fn doc_choices(&self, popup: Popup) -> Vec<PopupRow> {
        let tools = self.editor().get_tools();
        let zoom = self.editor().get_zoom().to_string();
        let picked = |values: &[&str], act: Act, unit: &str, now: &str| values.iter().map(|value| choice(&format!("{value}{unit}"), act, value, now == *value)).collect::<Vec<_>>();
        match popup {
            Popup::DocTemplates => TEMPLATES.iter().map(|template| choice(&self.text.t(template.name), Act::Blank, template.id, false)).collect(),
            Popup::Covers => COVERS.iter().map(|cover| choice(&self.text.t(cover.name), Act::DocCover, cover.id, false)).chain(self.doc_lines(&[Rule, Do("Xoá trang bìa hiện tại", Act::DocCover, "remove")])).collect(),
            Popup::Exports => self.doc_lines(EXPORTS),
            Popup::Paste => self.doc_lines(PASTES),
            Popup::Font => picked(&FONTS, Act::Font, "", &tools.font),
            Popup::Size => picked(&SIZES, Act::Size, "", &tools.size),
            Popup::LineHeight => [picked(&LINE_HEIGHTS, Act::LineHeight, "", &tools.spacing), self.doc_lines(SPACINGS)].concat(),
            Popup::BlockStyle => self.style_rows(),
            Popup::PaperSize => self.paper_rows(),
            Popup::Margins => self.margin_rows(),
            Popup::InsertTable => self.table_rows(),
            Popup::Zoom => std::iter::once(choice(&self.text.t("Vừa bề rộng trang"), Act::FitWidth, "", tools.fitted)).chain(picked(&ZOOMS, Act::ZoomTo, "%", if tools.fitted { "" } else { &zoom })).collect(),
            Popup::OnText => self.doc_lines(CLIPS).into_iter().chain(self.doc_lines(ON_TEXT)).collect(),
            Popup::OnTable => self.doc_lines(CLIPS).into_iter().chain(self.doc_lines(ON_TABLE)).collect(),
            Popup::Highlight => self.doc_lines(&[Do("Bỏ tô sáng", Act::Highlight, "")]),
            Popup::Ink => self.doc_lines(&[Do("Màu chữ mặc định", Act::Ink, "")]),
            Popup::Fill => self.doc_lines(&[Do("Không tô nền", Act::Fill, "")]),
            Popup::Pens => self.doc_pen_rows(),
            Popup::Charts | Popup::Diagrams => self.figure_rows(popup),
            Popup::TableLook => self.table_look_rows(),
            Popup::TableSize => self.table_size_rows(),
            Popup::DocIcons => self.icon_rows(),
            Popup::QuickParts => self.part_rows(),
            Popup::DocFiles => self.doc_lines(FILES),
            Popup::Merging => self.merging_rows(),
            Popup::Themes | Popup::ThemeColors | Popup::ThemeFonts | Popup::Gaps => self.doc_design_rows(popup),
            Popup::Equations => self.equation_rows(),
            Popup::Contents | Popup::Notes | Popup::Citations | Popup::Sources | Popup::Captions | Popup::IndexMarks | Popup::Dates | Popup::Symbols | Popup::Signatures | Popup::Chips => self.refs_rows(popup),
            Popup::Shapes | Popup::TextBoxes | Popup::WordArt | Popup::PictureWrap | Popup::PictureFrame | Popup::PictureSize | Popup::PictureTurn => self.doc_picture_rows(popup),
            Popup::PicturePlace | Popup::PictureOrder | Popup::PictureList | Popup::PictureEffects => self.picture_tool_rows(popup),
            Popup::Comments | Popup::Tracking | Popup::Accepting | Popup::Rejecting | Popup::Guarding | Popup::OnComment | Popup::OnChange | Popup::OnFault => self.review_rows(popup),
            Popup::MergeKinds | Popup::MergeLists | Popup::MergeEdit | Popup::MergeFields | Popup::MergeRules | Popup::MergeMatch | Popup::MergeFinish | Popup::OnRecipient => self.merge_rows(popup),
            _ if WORD_POPUPS.contains(&popup) => self.words_rows(popup),
            _ => self.page_rows(popup),
        }
    }

    pub(super) fn shown_style(&self, id: &str) -> String {
        let own = self.with_writing(|writing| writing.document.own_styles()).unwrap_or_default();
        own.into_iter().find(|style| style.0 == id).map_or_else(|| self.text.t(style_name(id)), |style| style.1)
    }

    pub(crate) fn doc_menu(&self, popup: Popup) -> Menu {
        let colors = match popup {
            Popup::Ink => Some(("Màu chữ", Act::Ink)),
            Popup::Highlight => Some(("Màu tô sáng", Act::Highlight)),
            Popup::Fill => Some(("Màu nền ô", Act::Fill)),
            Popup::Pens => Some(("Màu bút", Act::DocPen)),
            Popup::DocShade => Some(("Màu nền chữ", Act::DocShade)),
            Popup::PageColor => Some(("Màu trang", Act::PageColor)),
            _ => None,
        };
        Menu { rows: self.doc_choices(popup), colors: colors.map(|(title, act)| (self.text.t(title), act, &COLORS[..])) }
    }
}
