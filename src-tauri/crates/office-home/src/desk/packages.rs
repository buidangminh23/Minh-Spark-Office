use super::render::{told, Named};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const FIRST: &str = "mimetype";
const TYPES: &str = "[Content_Types].xml";
const DOCUMENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const TEMPLATE_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
const RELATIONS_TYPE: &str = "application/vnd.openxmlformats-package.relationships+xml";
const FLAT_HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<?mso-application progid=\"Word.Document\"?>\n<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">";
const STORED: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];
const UNKNOWN_TYPE: &str = "application/octet-stream";

pub(crate) fn packed(files: &[Named]) -> Result<Vec<u8>, String> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, file) in files {
        let is_stored = name == FIRST || STORED.iter().any(|ending| name.ends_with(ending));
        let method = if is_stored { CompressionMethod::Stored } else { CompressionMethod::Deflated };
        archive.start_file(name.as_str(), SimpleFileOptions::default().compression_method(method)).map_err(told)?;
        archive.write_all(file).map_err(told)?;
    }
    Ok(archive.finish().map_err(told)?.into_inner())
}

pub(crate) fn unpacked(package: &[u8]) -> Result<Vec<Named>, String> {
    let mut archive = ZipArchive::new(Cursor::new(package)).map_err(told)?;
    let count = archive.len();
    let read = |index: usize| {
        let mut entry = archive.by_index(index).map_err(told)?;
        let mut file = Vec::new();
        entry.read_to_end(&mut file).map_err(told)?;
        let name = entry.name().map_err(told)?.into_owned();
        Ok((name, file))
    };
    (0..count).map(read).collect()
}

fn words(file: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(file).map_err(told)
}

pub(super) fn template(document: &[u8]) -> Result<Vec<u8>, String> {
    let mut files = unpacked(document)?;
    let types = files.iter_mut().find(|file| file.0 == TYPES).ok_or("the document has no content types")?;
    types.1 = words(&types.1)?.replace(DOCUMENT_TYPE, TEMPLATE_TYPE).into_bytes();
    packed(&files)
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let after = tag.split_once(&format!(" {name}=\""))?.1;
    after.split_once('"').map(|parts| parts.0)
}

fn type_of<'a>(types: &'a str, name: &str) -> &'a str {
    let ending = name.rsplit_once('.').map_or("", |parts| parts.1);
    if ending == "rels" {
        return RELATIONS_TYPE;
    }
    let own = types.split('<').find(|tag| attribute(tag, "PartName").is_some_and(|part| part.trim_start_matches('/') == name));
    let usual = || types.split('<').find(|tag| attribute(tag, "Extension").is_some_and(|known| known.eq_ignore_ascii_case(ending)));
    own.or_else(usual).and_then(|tag| attribute(tag, "ContentType")).unwrap_or(UNKNOWN_TYPE)
}

fn without_declaration(xml: &str) -> &str {
    let xml = xml.trim_start_matches('\u{feff}').trim_start();
    if xml.starts_with("<?xml") { xml.split_once("?>").map_or(xml, |parts| parts.1.trim_start()) } else { xml }
}

pub(super) fn flat_xml(document: &[u8]) -> Result<Vec<u8>, String> {
    let mut files = unpacked(document)?;
    files.sort();
    let types = files.iter().find(|file| file.0 == TYPES).ok_or("the document has no content types")?;
    let types = words(&types.1)?;
    let mut made = FLAT_HEAD.to_owned();
    for (name, file) in files.iter().filter(|file| file.0 != TYPES && !file.0.ends_with('/')) {
        let kind = type_of(types, name);
        let head = format!("<pkg:part pkg:name=\"/{name}\" pkg:contentType=\"{kind}\"");
        made += &if kind.ends_with("xml") {
            format!("{head}><pkg:xmlData>{}</pkg:xmlData></pkg:part>", without_declaration(words(file)?))
        } else {
            format!("{head} pkg:compression=\"store\"><pkg:binaryData>{}</pkg:binaryData></pkg:part>", office_doc::wrapped(file, "\n"))
        };
    }
    Ok((made + "</pkg:package>").into_bytes())
}
