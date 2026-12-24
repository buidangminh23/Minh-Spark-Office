use crate::PdfError;
use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::value::RawValue;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const FILE: &str = "pdfDataUrl";
const PAGES: &str = "pageCount";
const COMMENTS: &str = "comments";
const KIND: &str = "kind";
const URL_PREFIX: &str = "data:application/pdf;base64,";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PdfComment {
    pub author: String,
    pub text: String,
    pub created_at: i64,
}

#[derive(Default)]
pub(crate) struct Content {
    others: BTreeMap<String, Box<RawValue>>,
    comments: Vec<Value>,
}

fn decode(url: &RawValue) -> Result<Option<Vec<u8>>, PdfError> {
    let raw = url.get();
    let owned: Option<String> = if raw.contains('\\') || !raw.starts_with('"') { serde_json::from_str(raw)? } else { None };
    let text = owned.as_deref().unwrap_or(raw).trim_matches('"');
    let encoded = text.split_once(',').map_or(text, |(_, encoded)| encoded);
    if encoded.is_empty() || raw == "null" {
        return Ok(None);
    }
    BASE64_STANDARD.decode(encoded).map(Some).map_err(|_| PdfError::Unreadable)
}

impl Content {
    pub fn read(bytes: &[u8]) -> Result<(Self, Option<Vec<u8>>), PdfError> {
        let fields: BTreeMap<String, &RawValue> = serde_json::from_slice(bytes)?;
        let file = fields.get(FILE).map(|url| decode(url)).transpose()?.flatten();
        let comments = fields.get(COMMENTS).map(|raw| serde_json::from_str(raw.get())).transpose()?.unwrap_or_default();
        let others = fields.into_iter().filter(|(name, _)| ![FILE, PAGES, COMMENTS, KIND].contains(&name.as_str())).map(|(name, raw)| (name, raw.to_owned())).collect();
        Ok((Self { others, comments }, file))
    }

    pub fn write(&self, file: &[u8], pages: usize) -> Result<Vec<u8>, PdfError> {
        let mut text = String::with_capacity(file.len() / 3 * 4 + 256);
        text.push_str(&format!("{{\"{KIND}\":\"pdf\",\"{FILE}\":\"{URL_PREFIX}"));
        BASE64_STANDARD.encode_string(file, &mut text);
        text.push_str(&format!("\",\"{PAGES}\":{pages},\"{COMMENTS}\":{}", serde_json::to_string(&self.comments)?));
        for (name, raw) in &self.others {
            text.push_str(&format!(",{}:{}", serde_json::to_string(name)?, raw.get()));
        }
        text.push('}');
        Ok(text.into_bytes())
    }

    pub fn comments(&self) -> Vec<PdfComment> {
        let text = |value: &Value, key: &str| value[key].as_str().unwrap_or_default().to_owned();
        self.comments.iter().map(|value| PdfComment { author: text(value, "author"), text: text(value, "text"), created_at: value["createdAt"].as_f64().unwrap_or_default() as i64 }).collect()
    }

    pub fn add_comment(&mut self, comment: &PdfComment) {
        let value = json!({ "id": format!("cmt-{}", comment.created_at), "author": comment.author, "text": comment.text, "createdAt": comment.created_at, "resolved": false });
        self.comments.insert(0, value);
    }
}
