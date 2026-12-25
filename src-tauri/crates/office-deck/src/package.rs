use crate::error::DeckError;
use crate::rels::HEADER;
use crate::xml::{self, Node};
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MAX_PARTS: usize = 10_000;
const MAX_UNPACKED: u64 = 200 * 1024 * 1024;
const OLE_SIGNATURE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENCRYPTED_STREAM: &str = "EncryptedPackage";
pub const CONTENT_TYPES: &str = "[Content_Types].xml";
const STORED: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "m4v", "mp3", "m4a"];

#[derive(Clone, Default)]
pub struct Package {
    parts: BTreeMap<String, Vec<u8>>,
}

impl Package {
    pub fn open(bytes: &[u8]) -> Result<Self, DeckError> {
        if bytes.starts_with(&OLE_SIGNATURE) {
            return Err(ole_error(bytes));
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(damaged)?;
        if archive.len() > MAX_PARTS {
            return Err(DeckError::TooManyParts);
        }
        let mut package = Self::default();
        let mut left = MAX_UNPACKED;
        for index in 0..archive.len() {
            let mut file = archive.by_index(index).map_err(unreadable)?;
            if file.is_dir() {
                continue;
            }
            let name = file.name().map_err(damaged)?.replace('\\', "/").trim_start_matches('/').to_owned();
            let mut data = Vec::new();
            let read = file.by_ref().take(left + 1).read_to_end(&mut data).map_err(damaged)? as u64;
            left = left.checked_sub(read).ok_or(DeckError::TooLarge)?;
            package.parts.insert(name, data);
        }
        Ok(package)
    }

    pub fn has(&self, path: &str) -> bool {
        self.parts.contains_key(path)
    }

    pub fn bytes(&self, path: &str) -> Option<&[u8]> {
        self.parts.get(path).map(Vec::as_slice)
    }

    pub fn text(&self, path: &str) -> Option<String> {
        self.bytes(path).map(xml::decode_bytes)
    }

    pub fn utf8(&self, path: &str) -> Option<String> {
        let text = self.text(path)?;
        let declared = text.strip_prefix("<?xml").and_then(|rest| rest.split_once("?>"));
        Some(match declared {
            Some((_, body)) => format!("{HEADER}{}", body.trim_start()),
            None => text,
        })
    }

    pub fn xml(&self, path: &str) -> Result<Option<Node>, DeckError> {
        self.bytes(path).map(xml::parse_bytes).transpose()
    }

    pub fn put(&mut self, path: impl Into<String>, data: impl Into<Vec<u8>>) {
        self.parts.insert(path.into(), data.into());
    }

    pub fn remove(&mut self, path: &str) {
        self.parts.remove(path);
    }

    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.parts.keys().map(String::as_str)
    }

    pub fn save(&self) -> Result<Vec<u8>, DeckError> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let first = self.parts.get_key_value(CONTENT_TYPES);
        let rest = self.parts.iter().filter(|(name, _)| *name != CONTENT_TYPES);
        for (name, data) in first.into_iter().chain(rest) {
            let method = if is_packed(name) { CompressionMethod::Stored } else { CompressionMethod::Deflated };
            writer.start_file(name.as_str(), SimpleFileOptions::default().compression_method(method)).map_err(unwritable)?;
            writer.write_all(data).map_err(unwritable)?;
        }
        Ok(writer.finish().map_err(unwritable)?.into_inner())
    }
}

fn is_packed(name: &str) -> bool {
    STORED.contains(&extension(name).as_str())
}

pub fn extension(path: &str) -> String {
    path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase()
}

fn damaged(error: impl std::fmt::Display) -> DeckError {
    DeckError::Damaged(error.to_string())
}

fn unwritable(error: impl std::fmt::Display) -> DeckError {
    DeckError::Package(error.to_string())
}

fn unreadable(error: zip::result::ZipError) -> DeckError {
    match error {
        zip::result::ZipError::UnsupportedArchive(detail) if detail.to_ascii_lowercase().contains("password") => DeckError::PasswordProtected,
        other => damaged(other),
    }
}

fn ole_error(bytes: &[u8]) -> DeckError {
    let name: Vec<u8> = ENCRYPTED_STREAM.encode_utf16().flat_map(u16::to_le_bytes).collect();
    if bytes.windows(name.len()).any(|window| window == name) {
        return DeckError::PasswordProtected;
    }
    DeckError::LegacyFormat
}
