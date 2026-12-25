use super::grids::number;
use super::{xps, FileFormat, Made, PagePicture, Part};
use crate::{Document, Opened};
use office_paint::Fonts;
use resvg::usvg::roxmltree::{Document as Xml, ParsingOptions};
use serde_json::{json, Value};

const DOT: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const HOSTILE: &str = "<script>alert(1)</script> \\write18{rm} {}&% $x_1^2$ ]]> \u{1}\"'";
const TITLE: &str = "Báo cáo <b>&\\write18{x}";

fn text(words: &str) -> Value {
    json!({ "type": "text", "text": words })
}

fn marked(words: &str, marks: Value) -> Value {
    json!({ "type": "text", "text": words, "marks": marks })
}

fn paragraph(content: Vec<Value>) -> Value {
    json!({ "type": "paragraph", "content": content })
}

fn heading(level: u8, words: &str) -> Value {
    json!({ "type": "heading", "attrs": { "level": level }, "content": [text(words)] })
}

fn cell(kind: &str, words: &str, spans: (u8, u8)) -> Value {
    json!({ "type": kind, "attrs": { "colspan": spans.0, "rowspan": spans.1 }, "content": [paragraph(vec![text(words)])] })
}

fn item(content: Vec<Value>) -> Value {
    json!({ "type": "listItem", "content": content })
}

fn body() -> Vec<Value> {
    let styles = json!([{ "type": "bold" }, { "type": "italic" }, { "type": "underline" }, { "type": "textStyle", "attrs": { "color": "#c00000" } }]);
    let link = json!([{ "type": "link", "attrs": { "href": "https://example.com/a?b=1&c=%20x" } }]);
    let script = json!([{ "type": "link", "attrs": { "href": "javascript:alert(1)" } }]);
    let inner = json!({ "type": "bulletList", "content": [item(vec![paragraph(vec![text("Con")])])] });
    let table = json!({ "type": "table", "content": [
        { "type": "tableRow", "content": [cell("tableHeader", "Hạng mục", (2, 1)), cell("tableHeader", "Tiền", (1, 1))] },
        { "type": "tableRow", "content": [cell("tableCell", "Dây cáp, \"loại 1\"", (1, 2)), cell("tableCell", "=1+1", (1, 1)), cell("tableCell", "1.234.567,5", (1, 1))] },
        { "type": "tableRow", "content": [cell("tableCell", HOSTILE, (1, 1)), cell("tableCell", "007", (1, 1))] }
    ] });
    vec![
        paragraph(vec![text("Lời mở đầu")]),
        heading(1, "Phần một: Điện"),
        paragraph(vec![text(HOSTILE), marked("Chữ đậm", styles), json!({ "type": "hardBreak" }), marked("trang chủ", link), marked("bẫy", script)]),
        paragraph(vec![text("Có chú thích"), json!({ "type": "footnote", "attrs": { "text": HOSTILE } }), json!({ "type": "equation", "attrs": { "latex": "\\frac{a}{b}", "display": false } }), json!({ "type": "equation", "attrs": { "latex": "\\write18{rm}", "display": false } })]),
        json!({ "type": "orderedList", "attrs": { "start": 3 }, "content": [item(vec![paragraph(vec![text("Ba")]), inner]), item(vec![paragraph(vec![text("Bốn")])])] }),
        json!({ "type": "taskList", "content": [{ "type": "taskItem", "attrs": { "checked": true }, "content": [paragraph(vec![text("Đã xong")])] }] }),
        json!({ "type": "blockquote", "content": [paragraph(vec![text("Trích dẫn")])] }),
        table,
        json!({ "type": "codeBlock", "content": [text("let a = \"{}\";\n\\end{verbatim}\\write18{ls}")] }),
        json!({ "type": "horizontalRule" }),
        json!({ "type": "pageBreak" }),
        heading(1, "Phần hai"),
        heading(3, "Mục nhỏ"),
        paragraph(vec![json!({ "type": "image", "attrs": { "src": DOT, "width": 120, "height": 80, "alt": "Ảnh \"mẫu\" <1>" } })]),
    ]
}

fn opened(content: Vec<Value>) -> Document {
    let page = json!({ "header": "Đầu trang\t{title}\t{date}", "pageNumbers": true, "differentFirstPage": true, "properties": { "author": "Nguyễn Văn A & <B>", "subject": "Thử" } });
    let file = json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": page });
    match Document::open(file.to_string().as_bytes()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

fn made(format: FileFormat, content: Vec<Value>) -> Made {
    format.write(&opened(content), &mut Fonts::new(), TITLE)
}

fn file(format: FileFormat) -> String {
    match made(format, body()) {
        Made::File(file) => String::from_utf8(file).unwrap(),
        other => panic!("{other:?}"),
    }
}

fn package(format: FileFormat) -> Vec<Part> {
    match made(format, body()) {
        Made::Package(parts) => parts,
        other => panic!("{other:?}"),
    }
}

fn part(parts: &[Part], name: &str) -> String {
    let found = parts.iter().find(|part| part.0 == name).unwrap_or_else(|| panic!("no {name} in {:?}", parts.iter().map(|part| &part.0).collect::<Vec<_>>()));
    String::from_utf8(found.1.clone()).unwrap()
}

fn parses(xml: &str) {
    let options = ParsingOptions { allow_dtd: true, ..Default::default() };
    if let Err(error) = Xml::parse_with_options(xml, options) {
        panic!("{error}\n{xml}");
    }
}

fn every_part_parses(parts: &[Part]) {
    const TEXT: [&str; 8] = [".xml", ".rels", ".opf", ".xhtml", ".fpage", ".fdoc", ".fdseq", "index.html"];
    for (name, bytes) in parts.iter().filter(|part| TEXT.iter().any(|ending| part.0.ends_with(ending))) {
        parses(std::str::from_utf8(bytes).unwrap_or_else(|_| panic!("{name}")));
    }
}

fn decoded(letter: &str) -> String {
    use base64::Engine;
    let first = letter.split("\r\n\r\n").nth(2).unwrap().replace("\r\n", "");
    String::from_utf8(base64::engine::general_purpose::STANDARD.decode(first).unwrap()).unwrap()
}

fn is_clean_page(page: &str) {
    assert!(!page.contains("<script>alert") && !page.contains("javascript:"), "{page}");
    for wanted in ["&lt;script&gt;", "Lời mở đầu", "<strong>", "#c00000", "colspan=\"2\"", "rowspan=\"2\"", "start=\"3\"", "href=\"https://example.com/a?b=1&amp;c=%20x\"", "<mfrac>", "<blockquote>"] {
        assert!(page.contains(wanted), "{wanted}\n{page}");
    }
}

#[test]
fn a_web_page_stands_alone_with_live_notes_and_formulas() {
    let page = file(FileFormat::Web);
    is_clean_page(&page);
    parses(&page);
    assert!(page.contains("id=\"note-1\"") && page.contains("href=\"#note-1\"") && page.contains(DOT));
    assert!(page.contains("<title>Báo cáo &lt;b&gt;&amp;\\write18{x}</title>") && page.contains("content=\"Nguyễn Văn A &amp; &lt;B&gt;\""));
}

#[test]
fn a_web_folder_keeps_its_pictures_beside_the_page() {
    let parts = package(FileFormat::WebFolder);
    let page = part(&parts, "index.html");
    is_clean_page(&page);
    every_part_parses(&parts);
    assert!(page.contains("src=\"images/anh-1.png\"") && parts.iter().any(|part| part.0 == "images/anh-1.png" && part.1.starts_with(b"\x89PNG")));
}

#[test]
fn single_files_carry_their_pictures() {
    for (format, name) in [(FileFormat::SingleWeb, "index.html"), (FileFormat::OldWord, "tai-lieu.htm")] {
        let letter = file(format);
        assert!(letter.is_ascii() && letter.starts_with("MIME-Version: 1.0\r\nContent-Type: multipart/related;"));
        assert!(letter.contains(&format!("Content-Location: file:///C:/MinhDocs/{name}")) && letter.contains("Content-Location: file:///C:/MinhDocs/anh-1.png"));
        assert!(letter.lines().all(|line| line.len() <= 200) && letter.ends_with("--\r\n"));
        let page = decoded(&letter);
        is_clean_page(&page);
        assert!(page.contains("src=\"anh-1.png\""));
    }
    assert!(decoded(&file(FileFormat::OldWord)).contains("@page WordSection1{size:"));
}

#[test]
fn an_open_document_is_well_formed() {
    let parts = package(FileFormat::OpenDocument);
    assert_eq!((parts[0].0.as_str(), parts[0].1.as_slice()), ("mimetype", &b"application/vnd.oasis.opendocument.text"[..]));
    every_part_parses(&parts);
    let content = part(&parts, "content.xml");
    for wanted in ["text:outline-level=\"1\"", "text:note-class=\"footnote\"", "table:number-columns-spanned=\"2\"", "table:number-rows-spanned=\"2\"", "<table:covered-table-cell/>", "text:start-value=\"3\"", "xlink:href=\"Pictures/anh-1.png\"", "fo:break-after=\"page\"", "Đã xong", "&lt;script&gt;"] {
        assert!(content.contains(wanted), "{wanted}\n{content}");
    }
    let styles = part(&parts, "styles.xml");
    assert!(styles.contains("Đầu trang") && styles.contains("<text:page-number") && styles.contains("style:header-first"), "{styles}");
    assert!(part(&parts, "META-INF/manifest.xml").contains("Pictures/anh-1.png"));
}

#[test]
fn a_book_has_a_chapter_for_every_main_heading() {
    let parts = package(FileFormat::Book);
    assert_eq!(parts[0].1, b"application/epub+zip");
    every_part_parses(&parts);
    let package = part(&parts, "OEBPS/content.opf");
    assert_eq!(package.matches("<itemref ").count(), 4, "{package}");
    assert!(package.contains("properties=\"mathml\"") && package.contains("<dc:creator>Nguyễn Văn A &amp; &lt;B&gt;</dc:creator>"));
    let contents = part(&parts, "OEBPS/nav.xhtml");
    assert!(contents.contains("<a href=\"c2.xhtml\">Phần một: Điện</a>") && contents.contains("<a href=\"c3.xhtml\">Phần hai</a>"), "{contents}");
    assert!(part(&parts, "OEBPS/c2.xhtml").contains("href=\"notes.xhtml#n1\"") && part(&parts, "OEBPS/notes.xhtml").contains("id=\"n1\""));
    assert!(part(&parts, "OEBPS/c3.xhtml").contains("src=\"images/i1.png\"") && parts.iter().any(|part| part.0 == "OEBPS/images/i1.png"));
}

fn braces_close(source: &str) -> bool {
    let (mut depth, mut is_escaped) = (0_i32, false);
    for letter in source.chars() {
        match letter {
            _ if is_escaped => is_escaped = false,
            '\\' => is_escaped = true,
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        assert!(depth >= 0, "{source}");
    }
    depth == 0
}

#[test]
fn rich_text_is_plain_letters_with_closed_groups() {
    let source = file(FileFormat::RichText);
    assert!(source.is_ascii() && source.starts_with("{\\rtf1\\ansi") && braces_close(&source));
    for wanted in ["\\\\write18\\{rm\\} \\{\\}&%", "\\clvmgf", "\\clvmrg", "\\footnote", "\\pngblip", "HYPERLINK \"https://example.com/a?b=1&c=%20x\"", "\\page\n", "{\\footer", "\\fldinst PAGE", "\\red192\\green0\\blue0;", "\\titlepg", "Ph\\u7847?n hai"] {
        assert!(source.contains(wanted), "{wanted}\n{source}");
    }
    assert!(!source.contains("javascript"));
}

#[test]
fn latex_never_runs_what_the_text_says() {
    let Made::Package(parts) = made(FileFormat::Latex, body()) else { panic!("pictures make a package") };
    let source = part(&parts, "tai-lieu.tex");
    assert!(!source.contains("\\write18") && !source.contains("\\end{verbatim}") && braces_close(&source), "{source}");
    for wanted in ["\\textbackslash{}write18\\{rm\\} \\{\\}\\&\\%", "$\\frac{a}{b}$", "\\section{Phần một: Điện}", "\\multicolumn{2}", "\\cline{", "\\setcounter{enumi}{2}", "\\item[$\\boxtimes$]", "\\footnote{", "\\includegraphics[width=3.17cm]{images/anh-1.png}", "\\href{https://example.com/a?b=1\\&c=\\%20x}", "\\newpage"] {
        assert!(source.contains(wanted), "{wanted}\n{source}");
    }
    for holder in ["itemize", "enumerate", "center", "tabularx", "quote", "document"] {
        assert_eq!(source.matches(&format!("\\begin{{{holder}}}")).count(), source.matches(&format!("\\end{{{holder}}}")).count(), "{holder}");
    }
    assert!(matches!(made(FileFormat::Latex, vec![paragraph(vec![text("Ngắn")])]), Made::File(_)));
}

#[test]
fn a_deck_opens_with_a_slide_for_every_heading() {
    let Made::File(content) = made(FileFormat::Deck, body()) else { panic!("a deck is one file") };
    let deck: Value = serde_json::from_slice(&content).unwrap();
    let slides = deck["presentation"]["slides"].as_array().unwrap();
    let titles: Vec<&str> = slides.iter().map(|slide| slide["elements"][0]["text"].as_str().unwrap()).collect();
    assert_eq!(titles, [TITLE, TITLE, "Phần một: Điện", "Phần một: Điện (tiếp)", "Phần một: Điện (tiếp)", "Phần hai", "Phần hai (tiếp)", "Chú thích"]);
    let file = office_deck::write(&content, "Mẫu", None).unwrap();
    let read = String::from_utf8(office_deck::read(&file, "Mẫu.pptx").unwrap().content).unwrap();
    for wanted in ["Lời mở đầu", "Hạng mục", "\"url\":\"https://example.com", "<script>alert(1)</script>"] {
        assert!(read.contains(wanted), "{wanted}\n{read}");
    }
    assert!(!read.contains("javascript:"));
}

#[test]
fn a_web_slideshow_shows_one_slide_first() {
    let page = file(FileFormat::Slideshow);
    assert_eq!(page.matches("class=\"active\"").count(), 1);
    assert!(page.contains("<h1>Phần một: Điện</h1>") && page.contains("&lt;script&gt;") && !page.contains("<script>alert"), "{page}");
}

#[test]
fn tables_become_sheets_and_comma_files() {
    let parts = package(FileFormat::Workbook);
    every_part_parses(&parts);
    let sheet = part(&parts, "xl/worksheets/sheet1.xml");
    for wanted in ["<v>1234567.5</v>", "=1+1</t>", ">007</t>", "<mergeCell ref=\"A1:B1\"/>", "<mergeCell ref=\"A2:A3\"/>", "&lt;script&gt;"] {
        assert!(sheet.contains(wanted), "{wanted}\n{sheet}");
    }
    assert!(!sheet.contains("<f>"));
    let Made::Tables(files) = made(FileFormat::Tables, body()) else { panic!("tables make files") };
    let words = String::from_utf8(files[0].clone()).unwrap();
    assert!(words.starts_with("\u{feff}Hạng mục,,Tiền\r\n\"Dây cáp, \"\"loại 1\"\"\",=1+1,\"1.234.567,5\"\r\n") && words.ends_with("\r\n"), "{words}");
    assert!(matches!(made(FileFormat::Workbook, vec![paragraph(vec![text("Không bảng")])]), Made::Package(parts) if parts.is_empty()));
}

#[test]
fn only_real_numbers_are_numbers() {
    let known = [("12", "12"), ("-5", "-5"), ("1.234", "1234"), ("1.234.567,5", "1234567.5"), ("3.14", "3.14"), ("0,25", "0.25"), ("0", "0")];
    known.iter().for_each(|(text, value)| assert_eq!(number(text).as_deref(), Some(*value), "{text}"));
    ["007", "0900000000", "1,2,3", "12a", "", "-", "1.23.4", ",5", "1234567890123456"].iter().for_each(|text| assert_eq!(number(text), None, "{text}"));
}

#[test]
fn page_pictures_fill_an_xps_page() {
    let parts = xps(vec![PagePicture { jpeg: vec![1], pixels: (20, 40) }, PagePicture { jpeg: vec![2], pixels: (20, 40) }], (10.0, 20.0));
    every_part_parses(&parts);
    assert!(part(&parts, "Documents/1/Pages/2.fpage").contains("Viewbox=\"0,0,20,40\"") && part(&parts, "Documents/1/FixedDoc.fdoc").matches("<PageContent").count() == 2);
    assert_eq!(parts.last().map(|part| part.1.as_slice()), Some(&[2][..]));
}

#[test]
fn an_empty_document_still_makes_every_file() {
    for format in [FileFormat::Web, FileFormat::SingleWeb, FileFormat::WebFolder, FileFormat::OldWord, FileFormat::OpenDocument, FileFormat::RichText, FileFormat::Latex, FileFormat::Book, FileFormat::Deck, FileFormat::Slideshow] {
        match made(format, vec![paragraph(vec![])]) {
            Made::Package(parts) => every_part_parses(&parts),
            Made::File(file) => assert!(!file.is_empty(), "{format:?}"),
            Made::Tables(_) => panic!("{format:?}"),
        }
    }
}
