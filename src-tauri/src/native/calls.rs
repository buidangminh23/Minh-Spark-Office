use crate::native::editor::{uses_library, Editor, Failure, MAIN};
use crate::native::{library, Firebase};
use office_core::{Core, FileMeta, ImportedFile, ImportedPending, MetaPatch, Scope, ScopeImport};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tauri::ipc::{InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{AppHandle, Manager, WebviewWindow};

const HEADER_LENGTH_BYTES: usize = 4;
const NOTHING: &str = "null";
const EMPTY_LIST: &[u8] = b"[]";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    #[serde(default, deserialize_with = "present")]
    base_revision: Option<Option<String>>,
    #[serde(default)]
    deleted: bool,
    attempt: Option<String>,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

impl From<Pending> for ImportedPending {
    fn from(pending: Pending) -> Self {
        Self { base_revision: pending.base_revision, deleted: pending.deleted, attempt: pending.attempt }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "op")]
enum Call {
    Open { firebase: Firebase },
    ListFiles { scope: Scope },
    LoadContent { scope: Scope, id: String },
    SaveFile { scope: Scope, meta: FileMeta },
    ReplaceFile { scope: Scope, meta: FileMeta },
    UpdateMeta { scope: Scope, id: String, patch: MetaPatch },
    DuplicateFile { scope: Scope, id: String, new_id: String, name: String },
    RemoveFile { scope: Scope, id: String },
    ListVersions { scope: Scope, id: String },
    SaveVersion { scope: Scope, id: String, label: Option<String> },
    RestoreVersion { scope: Scope, id: String, version_id: String },
    DeleteVersion { scope: Scope, id: String, version_id: String },
    DiscardImport { scope: Scope },
    ImportFile { scope: Scope, id: String, meta: Option<FileMeta>, base_revision: Option<String>, pending: Option<Pending> },
    CompleteImport { imports: Vec<ScopeImport> },
    SaveOriginal { id: String, name: String },
    CopyOriginal { from: String, to: String },
    RemoveOriginal { id: String },
    WebChores,
    FinishWebChore { id: i64 },
    WebSession,
    AdoptSession { refresh_token: String },
    SignOut,
    StartEngine,
    SyncStatus,
    SyncNow,
    SetOpenFiles { holder: String, ids: Vec<String> },
    SaveHome { settings: Value },
    TakeRequests,
    GoHome,
}

#[derive(Deserialize)]
struct Header {
    #[serde(flatten)]
    call: Call,
    #[serde(default)]
    sizes: Vec<Option<usize>>,
}

struct Sections<'a>(Vec<Option<&'a [u8]>>);

impl<'a> Sections<'a> {
    fn get(&self, index: usize) -> Option<&'a [u8]> {
        self.0.get(index).copied().flatten()
    }

    fn required(&self, index: usize) -> Result<&'a [u8], Failure> {
        self.get(index).ok_or_else(broken_call)
    }
}

fn broken_call() -> Failure {
    Failure::new("library/bad-call", "the request is not readable")
}

fn split(body: &[u8]) -> Option<(Call, Sections<'_>)> {
    let (length, rest) = body.split_first_chunk::<HEADER_LENGTH_BYTES>()?;
    let (header, mut rest) = rest.split_at_checked(u32::from_le_bytes(*length) as usize)?;
    let header: Header = serde_json::from_slice(header).ok()?;
    let mut sections = Vec::with_capacity(header.sizes.len());
    for size in header.sizes {
        sections.push(match size {
            Some(size) => {
                let (section, after) = rest.split_at_checked(size)?;
                rest = after;
                Some(section)
            }
            None => None,
        });
    }
    rest.is_empty().then_some((header.call, Sections(sections)))
}

fn json(value: impl Serialize) -> Result<String, Failure> {
    serde_json::to_string(&value).map_err(|_| Failure::new("internal", "reply"))
}

fn done<E: Into<Failure>>(outcome: Result<(), E>) -> Result<String, Failure> {
    outcome.map(|()| NOTHING.to_owned()).map_err(Into::into)
}

fn stored_json(bytes: Option<Vec<u8>>) -> Result<String, Failure> {
    bytes.map_or_else(|| Ok(NOTHING.to_owned()), |bytes| String::from_utf8(bytes).map_err(|_| Failure::new("store/corrupt", "text")))
}

fn file_call(core: &Core, call: Call, sections: &Sections) -> Result<String, Failure> {
    match call {
        Call::ListFiles { scope } => json(core.list_files(&scope)?),
        Call::LoadContent { scope, id } => stored_json(core.load_content(&scope, &id)?),
        Call::SaveFile { scope, meta } => done(core.save_file(&scope, meta, sections.get(0))),
        Call::ReplaceFile { scope, meta } => done(core.replace_file(&scope, meta, sections.get(0), sections.get(1).unwrap_or(EMPTY_LIST))),
        Call::UpdateMeta { scope, id, patch } => json(core.update_meta(&scope, &id, patch)?),
        Call::DuplicateFile { scope, id, new_id, name } => json(core.duplicate_file(&scope, &id, &new_id, &name)?),
        Call::RemoveFile { scope, id } => done(core.remove_file(&scope, &id)),
        Call::ListVersions { scope, id } => stored_json(Some(core.list_versions(&scope, &id)?)),
        Call::SaveVersion { scope, id, label } => json(core.save_version(&scope, &id, sections.required(0)?, label.as_deref())?),
        Call::RestoreVersion { scope, id, version_id } => stored_json(core.restore_version(&scope, &id, &version_id)?),
        Call::DeleteVersion { scope, id, version_id } => done(core.delete_version(&scope, &id, &version_id)),
        other => library_call(core, other, sections),
    }
}

fn library_call(core: &Core, call: Call, sections: &Sections) -> Result<String, Failure> {
    match call {
        Call::DiscardImport { scope } => done(core.discard_import(&scope)),
        Call::ImportFile { scope, id, meta, base_revision, pending } => {
            let versions = sections.get(1).unwrap_or(EMPTY_LIST);
            let file = ImportedFile { id, meta, content: sections.get(0), versions, base_revision, pending: pending.map(Into::into) };
            done(core.import_file(&scope, file))
        }
        Call::CompleteImport { imports } => done(core.complete_import(&imports)),
        Call::SaveOriginal { id, name } => done(core.save_original(&id, &name, sections.required(0)?)),
        Call::CopyOriginal { from, to } => done(core.copy_original(&from, &to)),
        Call::RemoveOriginal { id } => done(core.remove_original(&id)),
        Call::WebChores => json(core.web_chores()?),
        Call::FinishWebChore { id } => done(core.finish_web_chore(id)),
        Call::WebSession => json(core.web_session()),
        Call::AdoptSession { refresh_token } => json(core.adopt_session(&refresh_token)?),
        Call::SignOut => done(core.sign_out()),
        Call::StartEngine => done(core.start_engine()),
        Call::SyncStatus => json(core.sync_status()),
        Call::SyncNow => {
            core.sync_now();
            Ok(NOTHING.to_owned())
        }
        _ => Err(broken_call()),
    }
}

fn main_only(call: &Call) -> bool {
    matches!(call, Call::Open { .. } | Call::TakeRequests | Call::GoHome | Call::AdoptSession { .. } | Call::SignOut | Call::StartEngine | Call::DiscardImport { .. } | Call::ImportFile { .. } | Call::CompleteImport { .. })
}

fn forbidden() -> Failure {
    Failure::new("library/forbidden", "this window may not use the library")
}

fn run(app: &AppHandle, window: &str, body: &[u8]) -> Result<String, Failure> {
    let editor = app.state::<Editor>();
    let (call, sections) = split(body).ok_or_else(broken_call)?;
    if window != MAIN && main_only(&call) {
        return Err(forbidden());
    }
    match call {
        Call::Open { firebase } => json(editor.open(app, firebase)?.is_ready().map_err(library::unavailable)?),
        Call::TakeRequests => json(editor.take_requests()),
        Call::SaveHome { settings } => done(Editor::save_home(&settings)),
        Call::GoHome => done(editor.go_home(app)),
        Call::SetOpenFiles { holder, ids } => {
            editor.set_open(window, holder, ids);
            Ok(NOTHING.to_owned())
        }
        call => file_call(&editor.core()?, call, &sections),
    }
}

fn bytes(body: &InvokeBody) -> Result<Vec<u8>, Failure> {
    match body {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(value) => Vec::<u8>::deserialize(value).map_err(|_| broken_call()),
    }
}

#[tauri::command]
pub async fn library(window: WebviewWindow, request: Request<'_>) -> Result<Response, Failure> {
    if !uses_library(window.label()) {
        return Err(forbidden());
    }
    let body = bytes(request.body())?;
    let (app, label) = (window.app_handle().clone(), window.label().to_owned());
    tauri::async_runtime::spawn_blocking(move || run(&app, &label, &body))
        .await
        .map_err(|_| Failure::new("internal", "library task"))?
        .map(|text| Response::new(InvokeResponseBody::Json(text)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(header: &str, sections: &[&[u8]]) -> Vec<u8> {
        [&(header.len() as u32).to_le_bytes(), header.as_bytes(), &sections.concat()].concat()
    }

    #[test]
    fn a_framed_call_keeps_names_and_sections_apart() {
        let header = r#"{"op":"duplicateFile","scope":{"kind":"account","uid":"u"},"id":"a","newId":"b","name":"Bản sao","sizes":[2,null,3]}"#;
        let body = frame(header, &[b"ab", b"cde"]);
        let (call, sections) = split(&body).unwrap();
        assert!(matches!(call, Call::DuplicateFile { scope: Scope::Account(uid), new_id, name, .. } if uid == "u" && new_id == "b" && name == "Bản sao"));
        assert_eq!((sections.get(0), sections.get(1), sections.get(2)), (Some(b"ab".as_slice()), None, Some(b"cde".as_slice())));
    }

    #[test]
    fn a_cut_or_padded_call_is_refused() {
        let body = frame(r#"{"op":"webChores","sizes":[4]}"#, &[b"ab"]);
        assert!(split(&body).is_none());
        assert!(split(&frame(r#"{"op":"webChores"}"#, &[b"ab"])).is_none());
        assert!(split(&[1, 0]).is_none());
    }

    #[test]
    fn a_missing_base_differs_from_an_empty_one() {
        let read = |text: &str| ImportedPending::from(serde_json::from_str::<Pending>(text).unwrap());
        assert_eq!(read(r#"{"deleted":true}"#).base_revision, None);
        assert_eq!(read(r#"{"baseRevision":null}"#).base_revision, Some(None));
        assert_eq!(read(r#"{"baseRevision":"r"}"#).base_revision, Some(Some("r".into())));
    }
}
