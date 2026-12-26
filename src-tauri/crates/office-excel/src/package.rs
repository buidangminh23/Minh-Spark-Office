use crate::error::ExcelError;
use crate::xml::{self, Element};
use base64::Engine;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const COMPOUND_FILE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENCRYPTED_STREAM: &str = "EncryptedPackage";
const MAX_FILE: usize = 256 << 20;
const MAX_ENTRIES: usize = 10_000;
const MAX_PART: u64 = 200 << 20;
const MAX_TOTAL: u64 = 400 << 20;
const MAX_ARCHIVE_LETTERS: usize = 32_000_000;
const HYPERLINK: &str = "hyperlink";
const THEME_FOLDER: &str = "xl/theme/";
const REBUILT_PARTS: [&str; 5] = ["xl/vbaProject.bin", "xl/sharedStrings.xml", "xl/styles.xml", "xl/calcChain.xml", "xl/metadata.xml"];
const REBUILT_FOLDERS: [&str; 3] = ["docProps/", "customXml/", "_rels/"];

pub struct Package<'a> {
    archive: ZipArchive<Cursor<&'a [u8]>>,
    names: Vec<String>,
    budget: u64,
}

#[derive(Clone, Debug)]
pub struct Relation {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub external: bool,
}

fn holds_wide(bytes: &[u8], text: &str) -> bool {
    let wide: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
    bytes.windows(wide.len()).any(|window| window == wide)
}

fn refused(bytes: &[u8]) -> Option<ExcelError> {
    if bytes.len() > MAX_FILE {
        return Some(ExcelError::TooLarge);
    }
    if bytes.starts_with(&COMPOUND_FILE) {
        return Some(if holds_wide(bytes, ENCRYPTED_STREAM) { ExcelError::Encrypted } else { ExcelError::LegacyFormat });
    }
    (!bytes.starts_with(b"PK")).then_some(ExcelError::NotExcel)
}

fn resolved(part: &str, target: &str) -> String {
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_owned();
    }
    let mut segments: Vec<&str> = part.split('/').collect();
    segments.pop();
    for piece in target.split('/') {
        match piece {
            ".." => drop(segments.pop()),
            "." => {}
            piece => segments.push(piece),
        }
    }
    segments.join("/")
}

impl<'a> Package<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Self, ExcelError> {
        if let Some(error) = refused(bytes) {
            return Err(error);
        }
        let archive = ZipArchive::new(Cursor::new(bytes))?;
        if archive.len() > MAX_ENTRIES {
            return Err(ExcelError::TooLarge);
        }
        let names = archive.file_names().map(|name| name.map(|name| name.into_owned())).collect::<Result<_, _>>()?;
        Ok(Self { archive, names, budget: MAX_TOTAL })
    }

    pub fn names(&self) -> &[String] {
        &self.names
    }

    pub fn text(&mut self, path: &str) -> Result<Option<String>, ExcelError> {
        if !self.names.iter().any(|name| name == path) {
            return Ok(None);
        }
        let limit = MAX_PART.min(self.budget);
        let mut bytes = Vec::new();
        self.archive.by_name(path)?.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(ExcelError::TooLarge);
        }
        self.budget -= bytes.len() as u64;
        xml::utf8(bytes).map(Some)
    }

    pub fn xml(&mut self, path: &str) -> Result<Option<Element>, ExcelError> {
        self.text(path)?.map(|text| xml::parse(&text)).transpose()
    }

    pub fn relations(&mut self, part: &str) -> Result<Vec<Relation>, ExcelError> {
        let (folder, file) = part.rsplit_once('/').unwrap_or(("", part));
        let Some(root) = self.xml(&format!("{folder}/_rels/{file}.rels"))? else { return Ok(Vec::new()) };
        let relation = |entry: &Element| {
            let external = entry.get("TargetMode") == Some("External");
            let target = entry.get("Target")?;
            let kind = entry.get("Type")?.rsplit('/').next().unwrap_or_default().to_owned();
            Some(Relation {
                id: entry.get("Id")?.to_owned(),
                target: if external || kind == HYPERLINK { target.to_owned() } else { resolved(part, target) },
                kind,
                external,
            })
        };
        Ok(root.children("Relationship").filter_map(relation).collect())
    }

    pub fn source_archive(&mut self, rewritten: &[(String, String)]) -> Result<Option<String>, ExcelError> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let plain_theme = self.names.iter().filter(|name| name.starts_with(THEME_FOLDER) && !name.ends_with('/')).count() == 1;
        for index in 0..self.archive.len() {
            let file = self.archive.by_index_raw(index)?;
            let name = file.name()?.into_owned();
            let rebuilt = REBUILT_PARTS.contains(&name.as_str()) || REBUILT_FOLDERS.iter().any(|folder| name.starts_with(folder));
            let written = rewritten.iter().any(|(path, _)| *path == name);
            if file.is_dir() || rebuilt || written || (name.starts_with(THEME_FOLDER) && !plain_theme) {
                continue;
            }
            writer.raw_copy_file(file)?;
        }
        for (path, text) in rewritten {
            writer.start_file(path.as_str(), SimpleFileOptions::default())?;
            writer.write_all(text.as_bytes())?;
        }
        let packed = base64::engine::general_purpose::STANDARD.encode(writer.finish()?.into_inner());
        Ok((packed.len() <= MAX_ARCHIVE_LETTERS).then_some(packed))
    }
}
