use crate::error::{CoreError, Result};
use serde::{Deserialize, Deserializer, Serialize};

pub const MAX_VERSIONS: usize = 30;
const MAX_SAFE_NUMBER: f64 = 9_007_199_254_740_991.0;
const MAX_NAME_LENGTH: usize = 1024;
const MAX_PREVIEW_LENGTH: usize = 8000;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "uid")]
pub enum Scope {
    Drafts,
    Account(String),
}

impl Scope {
    pub(crate) fn key(&self) -> String {
        match self {
            Scope::Drafts => "drafts".to_owned(),
            Scope::Account(uid) => format!("user:{uid}"),
        }
    }

    pub(crate) fn is_account(&self) -> bool {
        matches!(self, Scope::Account(_))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Doc,
    Sheet,
    Pdf,
    Slide,
    Image,
}

impl FileKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FileKind::Doc => "doc",
            FileKind::Sheet => "sheet",
            FileKind::Pdf => "pdf",
            FileKind::Slide => "slide",
            FileKind::Image => "image",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        [FileKind::Doc, FileKind::Sheet, FileKind::Pdf, FileKind::Slide, FileKind::Image].into_iter().find(|kind| kind.as_str() == text)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileMeta {
    pub id: String,
    pub name: String,
    pub kind: FileKind,
    pub created_at: f64,
    pub updated_at: f64,
    pub opened_at: f64,
    pub starred: bool,
    #[serde(deserialize_with = "required_option")]
    pub deleted_at: Option<f64>,
    pub size: f64,
    pub preview: String,
}

fn required_option<'de, D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Option<f64>, D::Error> {
    Option::deserialize(deserializer)
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

pub(crate) fn safe_number(value: f64) -> bool {
    value.is_finite() && (0.0..=MAX_SAFE_NUMBER).contains(&value)
}

pub(crate) fn within(text: &str, limit: usize) -> bool {
    text.len() <= limit || text.encode_utf16().count() <= limit
}

pub fn valid_id(id: &str) -> bool {
    (1..=160).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

impl FileMeta {
    pub fn validate(&self) -> Result<()> {
        let numbers = [self.created_at, self.updated_at, self.opened_at, self.size, self.deleted_at.unwrap_or(0.0)];
        if !valid_id(&self.id) {
            return Err(CoreError::invalid_data("file identifier"));
        }
        if !within(&self.name, MAX_NAME_LENGTH) || !within(&self.preview, MAX_PREVIEW_LENGTH) || !numbers.into_iter().all(safe_number) {
            return Err(CoreError::invalid_data("file metadata"));
        }
        Ok(())
    }

    pub(crate) fn same_as(&self, other: &FileMeta) -> bool {
        FileMeta { opened_at: other.opened_at, ..self.clone() } == *other
    }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetaPatch {
    pub name: Option<String>,
    pub kind: Option<FileKind>,
    pub created_at: Option<f64>,
    pub updated_at: Option<f64>,
    pub opened_at: Option<f64>,
    pub starred: Option<bool>,
    #[serde(deserialize_with = "present")]
    pub deleted_at: Option<Option<f64>>,
    pub size: Option<f64>,
    pub preview: Option<String>,
}

impl MetaPatch {
    pub(crate) fn only_opens(&self) -> bool {
        MetaPatch { opened_at: None, ..self.clone() } == MetaPatch::default()
    }

    pub(crate) fn apply(self, meta: &mut FileMeta) {
        fn set<T>(target: &mut T, value: Option<T>) {
            if let Some(value) = value {
                *target = value;
            }
        }
        set(&mut meta.name, self.name);
        set(&mut meta.kind, self.kind);
        set(&mut meta.created_at, self.created_at);
        set(&mut meta.updated_at, self.updated_at);
        set(&mut meta.opened_at, self.opened_at);
        set(&mut meta.starred, self.starred);
        set(&mut meta.deleted_at, self.deleted_at);
        set(&mut meta.size, self.size);
        set(&mut meta.preview, self.preview);
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub id: String,
    pub file_id: String,
    pub timestamp: f64,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum WebChore {
    CopySource { from: String, to: String },
    RemoveSource { id: String },
    AutoSave { on: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncState {
    Connecting,
    Syncing,
    Synced,
    Offline,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncStatus {
    pub state: SyncState,
    pub pending: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub uid: String,
    pub email: String,
    pub display_name: String,
    pub photo_url: String,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSession {
    pub profile: Session,
    pub refresh_token: String,
    pub id_token: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SignIn {
    pub code: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "value")]
pub enum SignInEvent {
    Completed(Session),
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "value")]
pub enum CoreEvent {
    FilesChanged(Scope),
    SyncStatus(SyncStatus),
    SessionChanged(Option<Session>),
    SignIn(SignInEvent),
}

#[derive(Default)]
pub struct ImportedPending {
    pub base_revision: Option<Option<String>>,
    pub deleted: bool,
    pub attempt: Option<String>,
}

pub struct ImportedFile<'a> {
    pub id: String,
    pub meta: Option<FileMeta>,
    pub content: Option<&'a [u8]>,
    pub versions: &'a [u8],
    pub base_revision: Option<String>,
    pub pending: Option<ImportedPending>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportManifest {
    pub file_ids: Vec<String>,
    pub deleted_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ScopeImport {
    pub scope: Scope,
    pub manifest: ImportManifest,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub finished: bool,
    pub staged_ids: Vec<String>,
}

pub fn now_ms() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64
}

pub(crate) fn local_time_label() -> String {
    chrono::Local::now().format("%H:%M:%S %-d/%-m/%Y").to_string()
}

pub(crate) fn new_uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}
