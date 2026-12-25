use crate::error::WordError;
use crate::xml::{parse, Element};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const COMPOUND_FILE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENCRYPTED_STREAM: &str = "EncryptedPackage";
const MAX_FILE: usize = 512 << 20;
const MAX_ENTRIES: usize = 10_000;
const MAX_PART: u64 = 160 << 20;
const MAX_TOTAL: u64 = 512 << 20;

pub struct Package<'a> {
    archive: ZipArchive<Cursor<&'a [u8]>>,
    names: Vec<String>,
    budget: u64,
}

fn holds_wide(bytes: &[u8], text: &str) -> bool {
    let wide: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
    bytes.windows(wide.len()).any(|window| window == wide)
}

fn refused(bytes: &[u8]) -> Option<WordError> {
    if bytes.len() > MAX_FILE {
        return Some(WordError::TooLarge);
    }
    if bytes.starts_with(&COMPOUND_FILE) {
        return Some(if holds_wide(bytes, ENCRYPTED_STREAM) { WordError::Encrypted } else { WordError::LegacyFormat });
    }
    (!bytes.starts_with(b"PK")).then_some(WordError::NotWord)
}

impl<'a> Package<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Self, WordError> {
        if let Some(error) = refused(bytes) {
            return Err(error);
        }
        let archive = ZipArchive::new(Cursor::new(bytes))?;
        if archive.len() > MAX_ENTRIES {
            return Err(WordError::TooLarge);
        }
        let names = archive.file_names().map(|name| name.map(|name| name.into_owned())).collect::<Result<_, _>>()?;
        Ok(Self { archive, names, budget: MAX_TOTAL })
    }

    pub fn names(&self) -> &[String] {
        &self.names
    }

    pub fn actual_name(&self, path: &str) -> Option<String> {
        let path = path.trim_start_matches('/');
        let exact = self.names.iter().find(|name| *name == path);
        exact.or_else(|| self.names.iter().find(|name| name.replace('\\', "/").trim_start_matches('/').eq_ignore_ascii_case(path))).cloned()
    }

    pub fn part(&mut self, path: &str) -> Result<Option<Vec<u8>>, WordError> {
        let Some(name) = self.actual_name(path) else { return Ok(None) };
        let limit = MAX_PART.min(self.budget);
        let mut bytes = Vec::new();
        self.archive.by_name(&name)?.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(WordError::TooLarge);
        }
        self.budget -= bytes.len() as u64;
        Ok(Some(bytes))
    }

    pub fn xml(&mut self, path: &str) -> Result<Option<Element>, WordError> {
        self.part(path)?.map(|bytes| parse(&bytes)).transpose()
    }
}

#[derive(Default)]
pub struct Builder {
    parts: Vec<(String, Vec<u8>)>,
}

impl Builder {
    pub fn add(&mut self, name: &str, bytes: Vec<u8>) {
        match self.parts.iter_mut().find(|part| part.0 == name) {
            Some(part) => part.1 = bytes,
            None => self.parts.push((name.to_owned(), bytes)),
        }
    }

    pub fn has(&self, name: &str) -> bool {
        self.parts.iter().any(|part| part.0 == name)
    }

    pub fn finish(self) -> Result<Vec<u8>, WordError> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in self.parts {
            writer.start_file(name, SimpleFileOptions::default())?;
            writer.write_all(&bytes)?;
        }
        Ok(writer.finish()?.into_inner())
    }
}

pub fn revised(original: &[u8], changed: Builder) -> Result<Vec<u8>, WordError> {
    let mut source = ZipArchive::new(Cursor::new(original))?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::with_capacity(original.len())));
    let mut parts = changed.parts;
    for index in 0..source.len() {
        let entry = source.by_index_raw(index)?;
        let name = entry.name()?.into_owned();
        let Some(at) = parts.iter().position(|part| part.0 == name) else {
            writer.raw_copy_file(entry)?;
            continue;
        };
        writer.start_file(name, SimpleFileOptions::default())?;
        writer.write_all(&parts.remove(at).1)?;
    }
    for (name, bytes) in parts {
        writer.start_file(name, SimpleFileOptions::default())?;
        writer.write_all(&bytes)?;
    }
    Ok(writer.finish()?.into_inner())
}
