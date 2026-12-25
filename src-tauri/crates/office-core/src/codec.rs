use crate::error::{CoreError, Result};
use crate::json_shape::{fingerprint, validate_content};
use crate::model::{safe_number, valid_id, within, FileKind, FileMeta, MAX_VERSIONS};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::HashSet;
use std::io::{Read, Write};

pub(crate) const MAX_COMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAX_UNCOMPRESSED_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const CHUNK_CHARACTERS: usize = 600_000;
pub(crate) const CHUNK_BYTES: usize = CHUNK_CHARACTERS / 4 * 3;
pub(crate) const MAX_CHUNKS: usize = 600;
pub(crate) const LEGACY_MAX_CHUNKS: usize = 14;
pub(crate) const LEGACY_MAX_COMPRESSED_BYTES: u64 = 6 * 1024 * 1024;
pub(crate) const LEGACY_MAX_UNCOMPRESSED_BYTES: u64 = 32 * 1024 * 1024;
const LOCAL_LEVEL: u32 = 3;
const CLOUD_LEVEL: u32 = 6;
const MAX_ID_LENGTH: usize = 160;
const MAX_LABEL_LENGTH: usize = 1024;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Packed(pub Vec<u8>);

impl Packed {
    pub fn from_json(json: &[u8]) -> Result<Self> {
        let mut encoder = GzEncoder::new(Vec::with_capacity(json.len() / 4 + 64), Compression::new(LOCAL_LEVEL));
        encoder.write_all(json)?;
        Ok(Self(encoder.finish()?))
    }

    pub fn reader(&self) -> GzDecoder<&[u8]> {
        GzDecoder::new(self.0.as_slice())
    }

    pub fn append_to(&self, target: &mut Vec<u8>) -> Result<()> {
        self.reader().read_to_end(target).map_err(|_| CoreError::new("store/corrupt", "stored content"))?;
        Ok(())
    }

    pub fn unpack(&self) -> Result<Vec<u8>> {
        let mut json = Vec::new();
        self.append_to(&mut json)?;
        Ok(json)
    }

    fn same_as(&self, other: &Packed) -> Result<bool> {
        Ok(self == other || fingerprint(self.reader())? == fingerprint(other.reader())?)
    }
}

#[derive(Clone)]
pub(crate) struct Version {
    pub id: String,
    pub timestamp: f64,
    pub label: String,
    pub content: Packed,
}

#[derive(Clone)]
pub(crate) struct Record {
    pub id: String,
    pub meta: Option<FileMeta>,
    pub content: Option<Packed>,
    pub versions: Vec<Version>,
}

impl Record {
    pub fn deleted(id: &str) -> Self {
        Self { id: id.to_owned(), meta: None, content: None, versions: Vec::new() }
    }

    pub fn same_as(&self, other: &Record) -> Result<bool> {
        let same_meta = match (&self.meta, &other.meta) {
            (None, None) => return Ok(true),
            (Some(mine), Some(theirs)) => mine.same_as(theirs),
            _ => false,
        };
        let same_heads = self.versions.len() == other.versions.len()
            && self.versions.iter().zip(&other.versions).all(|(a, b)| a.id == b.id && a.timestamp == b.timestamp && a.label == b.label);
        if !same_meta || !same_heads {
            return Ok(false);
        }
        match (&self.content, &other.content) {
            (None, None) => {}
            (Some(mine), Some(theirs)) if mine.same_as(theirs)? => {}
            _ => return Ok(false),
        }
        for (mine, theirs) in self.versions.iter().zip(&other.versions) {
            if !mine.content.same_as(&theirs.content)? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawVersion<'a> {
    id: String,
    file_id: String,
    timestamp: f64,
    label: String,
    #[serde(borrow)]
    content: &'a RawValue,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPayload<'a> {
    #[serde(borrow)]
    content: &'a RawValue,
    #[serde(borrow)]
    versions: Vec<RawVersion<'a>>,
}

fn pack_versions(versions: Vec<RawVersion>, file_id: &str) -> Result<Vec<Version>> {
    let mut ids = HashSet::new();
    if versions.len() > MAX_VERSIONS {
        return Err(CoreError::invalid_data("too many versions"));
    }
    versions
        .into_iter()
        .map(|version| {
            let named = !version.id.is_empty() && within(&version.id, MAX_ID_LENGTH) && within(&version.label, MAX_LABEL_LENGTH);
            if !named || version.file_id != file_id || !safe_number(version.timestamp) || !ids.insert(version.id.clone()) {
                return Err(CoreError::invalid_data("file version"));
            }
            Ok(Version { id: version.id, timestamp: version.timestamp, label: version.label, content: Packed::from_json(version.content.get().as_bytes())? })
        })
        .collect()
}

pub(crate) fn parse_versions(json: &[u8], file_id: &str) -> Result<Vec<Version>> {
    let versions: Vec<RawVersion> = serde_json::from_slice(json).map_err(|_| CoreError::invalid_data("version list"))?;
    pack_versions(versions, file_id)
}

fn write_version(target: &mut impl Write, version: &Version, file_id: &str) -> Result<()> {
    let text = |value: &str| serde_json::to_string(value).map_err(|_| CoreError::invalid_data("version text"));
    write!(target, r#"{{"id":{},"fileId":{},"timestamp":{},"label":{},"content":"#, text(&version.id)?, text(file_id)?, version.timestamp, text(&version.label)?)?;
    std::io::copy(&mut version.content.reader(), target)?;
    target.write_all(b"}")?;
    Ok(())
}

pub(crate) fn write_versions(target: &mut impl Write, versions: &[Version], file_id: &str) -> Result<()> {
    target.write_all(b"[")?;
    for (index, version) in versions.iter().enumerate() {
        if index > 0 {
            target.write_all(b",")?;
        }
        write_version(target, version, file_id)?;
    }
    target.write_all(b"]")?;
    Ok(())
}

struct Counted<W> {
    inner: W,
    written: u64,
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let count = self.inner.write(bytes)?;
        self.written += count as u64;
        if self.written > MAX_UNCOMPRESSED_BYTES {
            return Err(std::io::ErrorKind::FileTooLarge.into());
        }
        Ok(count)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

pub(crate) struct Encoded {
    pub compressed: Vec<u8>,
    pub uncompressed_bytes: u64,
    pub sha256: String,
}

impl Encoded {
    pub fn chunk_count(&self) -> usize {
        self.compressed.len().div_ceil(CHUNK_BYTES)
    }

    pub fn chunk(&self, index: usize) -> String {
        let start = index * CHUNK_BYTES;
        STANDARD.encode(&self.compressed[start..self.compressed.len().min(start + CHUNK_BYTES)])
    }

    pub fn schema(&self) -> u8 {
        let legacy = self.chunk_count() <= LEGACY_MAX_CHUNKS
            && self.compressed.len() as u64 <= LEGACY_MAX_COMPRESSED_BYTES
            && self.uncompressed_bytes <= LEGACY_MAX_UNCOMPRESSED_BYTES;
        if legacy { 1 } else { 2 }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn too_large(error: CoreError) -> CoreError {
    if error.to_string().contains("FileTooLarge") {
        CoreError::new("cloud/payload-too-large", "uncompressed")
    } else {
        error
    }
}

pub(crate) fn encode_record(record: &Record) -> Result<Encoded> {
    let Some(meta) = &record.meta else {
        return Ok(Encoded { compressed: Vec::new(), uncompressed_bytes: 0, sha256: String::new() });
    };
    meta.validate()?;
    let content = record.content.as_ref().ok_or_else(|| CoreError::invalid_data("content is missing"))?;
    validate_content(content.reader(), meta.kind)?;
    for version in &record.versions {
        validate_content(version.content.reader(), meta.kind)?;
    }
    let mut output = Counted { inner: GzEncoder::new(Vec::new(), Compression::new(CLOUD_LEVEL)), written: 0 };
    let written = (|| -> Result<()> {
        output.write_all(br#"{"content":"#)?;
        std::io::copy(&mut content.reader(), &mut output)?;
        output.write_all(br#","versions":"#)?;
        write_versions(&mut output, &record.versions, &record.id)?;
        output.write_all(b"}")?;
        Ok(())
    })();
    written.map_err(too_large)?;
    let uncompressed_bytes = output.written;
    let compressed = output.inner.finish()?;
    if compressed.len() as u64 > MAX_COMPRESSED_BYTES || compressed.len().div_ceil(CHUNK_BYTES) > MAX_CHUNKS {
        return Err(CoreError::new("cloud/payload-too-large", "compressed"));
    }
    let sha256 = hex(digest(&SHA256, &compressed).as_ref());
    Ok(Encoded { compressed, uncompressed_bytes, sha256 })
}

pub(crate) struct Assembly {
    compressed: Vec<u8>,
    expected: usize,
}

impl Assembly {
    pub fn new(compressed_bytes: u64) -> Self {
        let expected = compressed_bytes as usize;
        Self { compressed: Vec::with_capacity(expected), expected }
    }

    pub fn push(&mut self, chunk: &str) -> Result<()> {
        let length = (self.expected - self.compressed.len()).min(CHUNK_BYTES);
        let before = self.compressed.len();
        STANDARD.decode_vec(chunk, &mut self.compressed).map_err(|_| CoreError::invalid_data("payload chunk"))?;
        if self.compressed.len() - before != length || length == 0 {
            return Err(CoreError::invalid_data("payload chunk length"));
        }
        Ok(())
    }

    pub fn decode(self, uncompressed_bytes: u64, sha256: &str, meta: FileMeta) -> Result<Record> {
        if self.compressed.len() != self.expected || hex(digest(&SHA256, &self.compressed).as_ref()) != sha256 {
            return Err(CoreError::invalid_data("payload checksum"));
        }
        let mut json = Vec::with_capacity(uncompressed_bytes as usize);
        GzDecoder::new(self.compressed.as_slice())
            .take(uncompressed_bytes + 1)
            .read_to_end(&mut json)
            .map_err(|_| CoreError::invalid_data("payload stream"))?;
        drop(self.compressed);
        if json.len() as u64 != uncompressed_bytes {
            return Err(CoreError::invalid_data("payload length"));
        }
        let payload: RawPayload = serde_json::from_slice(&json).map_err(|_| CoreError::invalid_data("payload"))?;
        validate_cloud_content(payload.content.get(), meta.kind)?;
        for version in &payload.versions {
            validate_cloud_content(version.content.get(), meta.kind)?;
        }
        Ok(Record { id: meta.id.clone(), content: Some(Packed::from_json(payload.content.get().as_bytes())?), versions: pack_versions(payload.versions, &meta.id)?, meta: Some(meta) })
    }
}

fn validate_cloud_content(json: &str, kind: FileKind) -> Result<()> {
    validate_content(json.as_bytes(), kind)
}

pub(crate) fn valid_revision(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            14 => *byte == b'4',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Manifest {
    pub schema: u8,
    pub revision: String,
    pub meta: Option<FileMeta>,
    pub chunk_count: usize,
    pub compressed_bytes: u64,
    pub uncompressed_bytes: u64,
    pub sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawManifest {
    schema: u8,
    revision: String,
    deleted: bool,
    meta: serde_json::Value,
    chunk_count: u64,
    encoding: String,
    compressed_bytes: u64,
    uncompressed_bytes: u64,
    sha256: String,
    #[serde(rename = "updatedAt")]
    _updated_at: String,
}

impl Manifest {
    pub fn parse(value: serde_json::Value, id: &str) -> Result<Self> {
        let invalid = || CoreError::invalid_data("cloud manifest");
        let raw: RawManifest = serde_json::from_value(value).map_err(|_| invalid())?;
        let (max_chunks, max_compressed, max_uncompressed) = match raw.schema {
            1 => (LEGACY_MAX_CHUNKS, LEGACY_MAX_COMPRESSED_BYTES, LEGACY_MAX_UNCOMPRESSED_BYTES),
            2 => (MAX_CHUNKS, MAX_COMPRESSED_BYTES, MAX_UNCOMPRESSED_BYTES),
            _ => return Err(invalid()),
        };
        if !valid_id(id) || !valid_revision(&raw.revision) || raw.encoding != "gzip-base64" {
            return Err(invalid());
        }
        let meta = if raw.deleted {
            let empty = raw.meta.is_null() && raw.chunk_count == 0 && raw.compressed_bytes == 0 && raw.uncompressed_bytes == 0 && raw.sha256.is_empty();
            if !empty {
                return Err(invalid());
            }
            None
        } else {
            let meta: FileMeta = serde_json::from_value(raw.meta).map_err(|_| invalid())?;
            meta.validate()?;
            let hashed = raw.sha256.len() == 64 && raw.sha256.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
            let sized = (1..=max_compressed).contains(&raw.compressed_bytes) && (1..=max_uncompressed).contains(&raw.uncompressed_bytes);
            let counted = raw.chunk_count == raw.compressed_bytes.div_ceil(CHUNK_BYTES as u64) && raw.chunk_count <= max_chunks as u64;
            if meta.id != id || !hashed || !sized || !counted {
                return Err(invalid());
            }
            Some(meta)
        };
        Ok(Self {
            schema: raw.schema,
            revision: raw.revision,
            meta,
            chunk_count: raw.chunk_count as usize,
            compressed_bytes: raw.compressed_bytes,
            uncompressed_bytes: raw.uncompressed_bytes,
            sha256: raw.sha256,
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn meta(id: &str, name: &str) -> FileMeta {
        FileMeta { id: id.into(), name: name.into(), kind: FileKind::Slide, created_at: 1.0, updated_at: 2.0, opened_at: 3.0, starred: false, deleted_at: None, size: 10.0, preview: String::new() }
    }

    pub(crate) fn slide(text: &str) -> String {
        format!(r#"{{"kind":"slide","presentation":{{"slides":[{{"text":{}}}]}}}}"#, serde_json::to_string(text).unwrap())
    }

    pub(crate) fn record(id: &str, text: &str) -> Record {
        let content = Packed::from_json(slide(text).as_bytes()).unwrap();
        let version = Version { id: "v_1".into(), timestamp: 5.0, label: "Bản \"đầu\"".into(), content: content.clone() };
        Record { id: id.into(), meta: Some(meta(id, "Tệp")), content: Some(content), versions: vec![version] }
    }

    fn decode(encoded: &Encoded, meta: FileMeta) -> Result<Record> {
        let mut assembly = Assembly::new(encoded.compressed.len() as u64);
        for index in 0..encoded.chunk_count() {
            assembly.push(&encoded.chunk(index))?;
        }
        assembly.decode(encoded.uncompressed_bytes, &encoded.sha256, meta)
    }

    fn noise(length: usize) -> String {
        let mut state = 7u64;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                char::from(b'!' + ((state >> 40) % 90) as u8)
            })
            .collect()
    }

    #[test]
    fn a_record_survives_the_cloud_format_in_several_chunks() {
        let original = record("deck", &noise(1_500_000));
        let encoded = encode_record(&original).unwrap();
        assert!(encoded.chunk_count() > 1);
        assert_eq!(encoded.chunk(0).len(), CHUNK_CHARACTERS);
        assert_eq!(encoded.schema(), 1);
        let decoded = decode(&encoded, meta("deck", "Tệp")).unwrap();
        assert!(decoded.same_as(&original).unwrap());
        assert_eq!(decoded.versions[0].label, "Bản \"đầu\"");
    }

    #[test]
    fn damaged_payloads_are_refused() {
        let encoded = encode_record(&record("deck", "x")).unwrap();
        let wrong = Encoded { sha256: "0".repeat(64), ..encode_record(&record("deck", "x")).unwrap() };
        assert!(decode(&wrong, meta("deck", "Tệp")).is_err());
        let short = Encoded { uncompressed_bytes: encoded.uncompressed_bytes - 1, ..encode_record(&record("deck", "x")).unwrap() };
        assert!(decode(&short, meta("deck", "Tệp")).is_err());
        assert!(decode(&encoded, meta("other", "Tệp")).is_err());
        assert!(encode_record(&Record { content: None, ..record("deck", "x") }).is_err());
    }

    #[test]
    fn manifests_follow_the_firestore_rules() {
        let good = serde_json::json!({
            "schema": 1, "revision": new_revision(), "deleted": false, "meta": meta("a", "A"), "chunkCount": 1, "encoding": "gzip-base64",
            "compressedBytes": 10, "uncompressedBytes": 20, "sha256": "a".repeat(64), "updatedAt": "2026-12-23T00:00:00Z"
        });
        assert!(Manifest::parse(good.clone(), "a").is_ok());
        assert!(Manifest::parse(good.clone(), "b").is_err());
        for (key, value) in [("schema", serde_json::json!(3)), ("chunkCount", serde_json::json!(2)), ("extra", serde_json::json!(true)), ("sha256", serde_json::json!("x")), ("deleted", serde_json::json!(true)), ("revision", serde_json::json!("x"))] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(Manifest::parse(bad, "a").is_err(), "{key}");
        }
    }

    fn new_revision() -> String {
        crate::model::new_uuid()
    }
}
