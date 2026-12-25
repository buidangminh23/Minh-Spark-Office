use super::super::packages::unpacked;
use super::*;
use crate::desk::Paper;
use crate::sheet::tests::{bench, Bench};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde_json::{json, Value};

const STEM: &str = "Hợp đồng <mẫu> & 1";
const HOSTILE: &str = "<script>alert(1)</script> \\write18{rm} {} & %";
const ID: &str = "none";

fn text(words: &str) -> Value {
    json!({ "type": "paragraph", "content": [{ "type": "text", "text": words }] })
}

fn letter(tables: usize) -> Vec<u8> {
    let cell = |words: &str| json!({ "type": "tableCell", "content": [text(words)] });
    let mut content = vec![json!({ "type": "heading", "attrs": { "level": 1 }, "content": [{ "type": "text", "text": "Điều khoản" }] }), text(HOSTILE), json!({ "type": "pageBreak" }), text("Trang sau")];
    content.extend((0..tables).map(|index| json!({ "type": "table", "content": [{ "type": "tableRow", "content": [cell("Tiền"), cell(&index.to_string())] }] })));
    let file = json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": {} });
    Paper::open(FileKind::Doc, file.to_string().as_bytes()).unwrap().unwrap().bytes().unwrap()
}

fn made(bench: &Bench, content: &[u8], ending: &str) -> Result<File, String> {
    Source { core: &bench.core, id: ID, stem: STEM, content }.make(ending)
}

fn parses(name: &str, file: &[u8]) {
    let mut reader = Reader::from_reader(file);
    let mut place = Vec::new();
    loop {
        match reader.read_event_into(&mut place) {
            Ok(Event::Eof) => return,
            Ok(_) => place.clear(),
            Err(error) => panic!("{name}: {error}"),
        }
    }
}

fn every_part_parses(package: &[u8]) -> Vec<File> {
    const TEXT: [&str; 7] = [".xml", ".rels", ".opf", ".xhtml", ".fpage", ".fdoc", ".fdseq"];
    let files = unpacked(package).unwrap();
    files.iter().filter(|file| TEXT.iter().any(|ending| file.0.ends_with(ending))).for_each(|(name, file)| parses(name, file));
    files
}

#[test]
fn packages_open_again_and_every_part_parses() {
    let (bench, content) = (bench(), letter(2));
    for (ending, wanted) in [("dotx", "word/document.xml"), ("odt", "content.xml"), ("epub", "OEBPS/content.opf"), ("pptx", "ppt/presentation.xml"), ("xlsx", "xl/worksheets/sheet2.xml"), ("xps", "Documents/1/Pages/2.fpage"), ("web-zip", "index.html")] {
        let files = every_part_parses(&made(&bench, &content, ending).unwrap().1);
        assert!(files.iter().any(|file| file.0 == wanted), "{ending} has no {wanted}");
    }
    for ending in ["odt", "epub"] {
        let file = made(&bench, &content, ending).unwrap().1;
        assert_eq!((&file[8..10], &file[30..38]), (&[0_u8, 0][..], &b"mimetype"[..]), "{ending} must start with its stored type");
    }
}

#[test]
fn a_template_and_a_single_xml_file_keep_the_words() {
    let (bench, content) = (bench(), letter(1));
    let (name, file) = made(&bench, &content, "dotx").unwrap();
    assert_eq!(name, format!("{STEM}.dotx"));
    let types = unpacked(&file).unwrap().into_iter().find(|file| file.0 == "[Content_Types].xml").unwrap().1;
    let types = String::from_utf8(types).unwrap();
    assert!(types.contains("template.main+xml") && !types.contains("document.main+xml"), "{types}");
    let read = String::from_utf8(office_word::read(&file).unwrap().content).unwrap();
    assert!(read.contains("Điều khoản") && read.contains("write18{rm}"), "{read}");
    let flat = made(&bench, &content, "xml").unwrap().1;
    parses("flat", &flat);
    let flat = String::from_utf8(flat).unwrap();
    assert!(flat.contains("<?mso-application progid=\"Word.Document\"?>") && flat.contains("pkg:name=\"/word/document.xml\"") && flat.contains("Điều khoản"));
    assert_eq!((flat.matches("<?xml ").count(), flat.contains("<script>")), (1, false));
}

#[test]
fn pages_are_named_and_kept_in_order() {
    let (bench, content) = (bench(), letter(0));
    for (ending, start) in [("png", &b"\x89PNG"[..]), ("jpg", &b"\xff\xd8\xff"[..]), ("webp", &b"RIFF"[..])] {
        let (name, file) = made(&bench, &content, ending).unwrap();
        assert_eq!(name, format!("{STEM} - anh {ending}.zip"));
        let pages = unpacked(&file).unwrap();
        assert_eq!(pages.iter().map(|page| page.0.clone()).collect::<Vec<_>>(), [1, 2].map(|page| format!("Hợp đồng _mẫu_ & 1 - trang {page}.{ending}")));
        assert!(pages.iter().all(|page| page.1.starts_with(start)), "{ending}");
    }
}

#[test]
fn tables_are_asked_for_plainly() {
    let bench = bench();
    for ending in ["csv", "xlsx"] {
        assert_eq!(made(&bench, &letter(0), ending).unwrap_err(), NO_TABLES);
        assert_eq!(known(NO_TABLES), Some(NO_TABLES));
    }
    assert_eq!(made(&bench, &letter(1), "csv").unwrap().0, format!("{STEM}.csv"));
    let (name, file) = made(&bench, &letter(2), "csv").unwrap();
    assert_eq!((name, unpacked(&file).unwrap().len()), (format!("{STEM} - bang csv.zip"), 2));
}

#[test]
fn the_bundle_holds_every_format() {
    let (bench, content) = (bench(), letter(1));
    let ((name, file), failed) = Source { core: &bench.core, id: ID, stem: STEM, content: &content }.bundle().unwrap();
    assert_eq!((name, failed), (format!("{STEM} - tat ca dinh dang.zip"), Vec::new()));
    assert_eq!(unpacked(&file).unwrap().len(), BUNDLE.len());
}
