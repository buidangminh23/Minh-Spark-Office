# Native home and shared document store

Stage 1 of the low-memory desktop app. The home screen, sign-in, storage and sync run in Rust. The system WebView starts only while a document, or a screen that exists only on the web, is open.

## Who it is for and how it is judged

| Question | Answer |
|---|---|
| Who | People who keep Office 23 open all day on a computer with 8 GB of memory |
| Today | Tauri window with the React home. A fresh start costs about 160 MB and the WebKit networking process grows without limit |
| First version | Native home, sign-in, local store, sync, handover to the editor and back |
| Left out | Native Sheets, Docs, Slides, PDF and Photos; settings, teams, MOS and conversion screens (they still open in the WebView); Android and iOS |
| Measured by | Whole app under 100 MB at the home screen after 10 minutes idle on macOS and Windows; no document lost or duplicated in the migration and sync tests |

## Processes

One executable, two modes. Only one mode stays alive.

| Mode | Started by | Runs |
|---|---|---|
| Home | Normal start, when the store is ready | Slint window, `office-core` |
| Editor | `--editor` plus a request, or a start before the store is ready | The current Tauri app, `office-core` behind commands |

Home to editor:

1. Home calls `Core::stop_engine`, which waits for the current pass to finish or be abandoned and releases the engine lease.
2. Home starts the same executable with `--editor --ready=<token> --request=<request>` and shows its opening state.
3. The editor calls `Core::start_engine`, shows its window and creates the file `ready-<token>` in the library folder.
4. Home exits. If the ready file does not appear in 30 seconds, or the editor exits first, home restarts its engine, stays open and shows an error. The new process writes `instance.json` only at the moment it announces ready, and after a failed handover the surviving process writes its own address back, so it stays reachable. A process started with `--ready` that cannot show the home screen exits without announcing; it never opens an editor in its place.

Editor to home uses the same steps the other way round (`--home --ready=<token>`). `src/lib/nativeHome.ts` asks for it after 600 ms without input when nothing holds the editor. Anything that needs the WebView holds it with `useKeepEditor` or `keepEditorDuring`: open tabs, a view other than the home, a dialog, a toast, a file being imported, a sign-in, an update being fetched. `home/busy` means another window is open and is retried; any other failure keeps the web home for the rest of the session.

A second start finds the running process through `instance.json` (loopback port and token) under `instance.lock`, hands over its files and exits. The home starts only when the start-up setting is `home` and the store is ready; `--home` skips the setting.

Requests: `open:<fileId>`, `new:<doc|sheet|slide|pdf>`, `import:<absolute path>`, `view:<settings|team|mos|convert|parts|templates|update>`, `template:<templateId>`. The editor process keeps `import:` for its own open-file queue; the page receives the others from `takeRequests`.

## Store

Directory: `<app data>/com.minhspark.office/library/`.

- `library.db`: SQLite, WAL, `synchronous=FULL`, `foreign_keys=ON`. Two processes may have it open during a handover.
- `firebase.json`: API key and project id, written by the first editor start because the home has no Vite environment.
- `home.json`: the settings the home needs (`recentCount`, `homeApps`, `language`, `accent`, `autoUpdate`, `startup`).
- `engine.lock`: exclusive OS file lock. The holder is the only process that syncs.
- `session.bin`: refresh token and profile. DPAPI (current user) on Windows, a `0600` file elsewhere. This is no weaker than the WebView profile that holds it today. A macOS keychain item is not used because the app is signed ad hoc, so every update would ask the user for access again.

A scope is `drafts` or `user:<uid>`. Every row belongs to one scope, and no call reads across scopes.

Document content is opaque UTF-8 JSON. The core never re-serialises it. It is stored gzip-compressed and streamed, so opening or syncing a file must not keep more than one uncompressed copy of it in memory.

A local change and its outbox entry commit in one SQLite transaction. That replaces the `unapplied`, `lost` and `incoming` recovery paths of `src/lib/syncEngine.ts`; the rest of its behaviour stays.

## Rust API

```rust
pub struct CoreConfig {
    pub data_dir: PathBuf,
    pub firebase: FirebaseConfig,
    pub endpoints: Endpoints,
}
pub struct FirebaseConfig { pub api_key: String, pub project_id: String }
pub struct Endpoints { pub identity: String, pub token: String, pub firestore: String }

pub enum Scope { Drafts, Account(String) }

#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub id: String, pub name: String, pub kind: FileKind,
    pub created_at: f64, pub updated_at: f64, pub opened_at: f64,
    pub starred: bool, pub deleted_at: Option<f64>, pub size: f64, pub preview: String,
}

#[derive(Clone)]
pub struct Core;

impl Core {
    pub fn open(config: CoreConfig) -> Result<Core, CoreError>;
    pub fn subscribe(&self, listener: impl Fn(CoreEvent) + Send + Sync + 'static) -> Subscription;

    pub fn is_ready(&self) -> Result<bool, CoreError>;
    pub fn active_scope(&self) -> Scope;

    pub fn list_files(&self, scope: &Scope) -> Result<Vec<FileMeta>, CoreError>;
    pub fn load_content(&self, scope: &Scope, id: &str) -> Result<Option<Vec<u8>>, CoreError>;
    pub fn save_file(&self, scope: &Scope, meta: FileMeta, content: Option<&[u8]>) -> Result<(), CoreError>;
    pub fn replace_file(&self, scope: &Scope, meta: FileMeta, content: Option<&[u8]>, versions: &[u8]) -> Result<(), CoreError>;
    pub fn update_meta(&self, scope: &Scope, id: &str, patch: MetaPatch) -> Result<Option<FileMeta>, CoreError>;
    pub fn duplicate_file(&self, scope: &Scope, id: &str, new_id: &str, name: &str) -> Result<Option<FileMeta>, CoreError>;
    pub fn remove_file(&self, scope: &Scope, id: &str) -> Result<(), CoreError>;

    pub fn list_versions(&self, scope: &Scope, file_id: &str) -> Result<Vec<u8>, CoreError>;
    pub fn save_version(&self, scope: &Scope, file_id: &str, content: &[u8], label: Option<&str>) -> Result<VersionInfo, CoreError>;
    pub fn restore_version(&self, scope: &Scope, file_id: &str, version_id: &str) -> Result<Option<Vec<u8>>, CoreError>;
    pub fn delete_version(&self, scope: &Scope, file_id: &str, version_id: &str) -> Result<(), CoreError>;

    pub fn begin_import(&self, scope: &Scope) -> Result<ImportProgress, CoreError>;
    pub fn import_file(&self, scope: &Scope, file: ImportedFile) -> Result<(), CoreError>;
    pub fn finish_import(&self, scope: &Scope, manifest: &ImportManifest) -> Result<(), CoreError>;
    pub fn mark_ready(&self) -> Result<(), CoreError>;
    pub fn discard_import(&self, scope: &Scope) -> Result<(), CoreError>;
    pub fn complete_import(&self, imports: &[ScopeImport]) -> Result<(), CoreError>;

    pub fn push_web_chore(&self, chore: &WebChore) -> Result<(), CoreError>;
    pub fn web_chores(&self) -> Result<Vec<(i64, WebChore)>, CoreError>;
    pub fn finish_web_chore(&self, id: i64) -> Result<(), CoreError>;

    pub fn session(&self) -> Option<Session>;
    pub fn begin_sign_in(&self) -> Result<SignIn, CoreError>;
    pub fn cancel_sign_in(&self);
    pub fn adopt_session(&self, refresh_token: &str) -> Result<Session, CoreError>;
    pub fn web_session(&self) -> Option<WebSession>;
    pub fn sign_out(&self) -> Result<(), CoreError>;

    pub fn start_engine(&self) -> Result<(), CoreError>;
    pub fn stop_engine(&self) -> bool;
    pub fn sync_status(&self) -> SyncStatus;
    pub fn sync_now(&self);
    pub fn set_active_file(&self, id: Option<&str>);
    pub fn set_open_files(&self, ids: &[String]);
}

pub enum CoreEvent { FilesChanged(Scope), SyncStatus(SyncStatus), SessionChanged(Option<Session>), SignIn(SignInEvent) }
pub enum SignInEvent { Completed(Session), Failed(String) }
pub struct SignIn { pub code: String, pub url: String }
pub struct Session { pub uid: String, pub email: String, pub display_name: String, pub photo_url: String }
pub struct SyncStatus { pub state: SyncState, pub pending: u32, pub message: Option<String> }
pub enum SyncState { Connecting, Syncing, Synced, Offline, Error }
pub enum WebChore { CopySource { from: String, to: String }, RemoveSource { id: String } }

pub struct ImportedFile<'a> {
    pub id: String, pub meta: Option<FileMeta>, pub content: Option<&'a [u8]>, pub versions: &'a [u8],
    pub base_revision: Option<String>, pub pending: Option<ImportedPending>,
}
pub struct ImportedPending { pub base_revision: Option<Option<String>>, pub deleted: bool }
pub struct ImportManifest { pub file_ids: Vec<String>, pub deleted_ids: Vec<String> }
```

Every method is safe to call from any thread. Local store calls may block for disk time only, never for the network. Listeners run on a core thread and must return quickly. `CoreError` has a stable `code()` string and never contains a token, a document name or document text.

## Import from the WebView

The editor owns this step, because only the WebView can read IndexedDB. It reads `minh-office-drafts`, every `minh-office-user:<uid>` and the matching `minh-office-sync:<uid>`, and sends each file to `import_file`.

- Imported rows stay in a staging area until `finish_import` finds exactly the listed ids. Before that, nothing imported is visible or synced.
- A repeated `import_file` for the same id replaces the staged row, so an interrupted import can run again.
- A scope that has finished importing refuses a second import with code `import/finished`.
- IndexedDB is never changed or deleted. If any value does not survive a JSON round trip, the import stops, `mark_ready` is not called and the app keeps working as it does today.

## Session

There is one signed-in account for the app. The core renews ID tokens itself. The WebView still needs Firebase Auth for teams and live editing, so before `initializeAuthentication` it asks for `web_session` and seeds the Firebase local persistence entry. If the user signs in or out in the WebView, it calls `adopt_session` or `sign_out`.

`web_session` returns the uid, profile, refresh token, ID token and expiry. It is exposed only to the main app window.

Native sign-in uses the existing protocol version 3 without changing it: `src/lib/desktopAuth.ts`, `src/lib/desktopLogin.ts` and the `desktopLogins` rules are the reference.

## Sync

The wire format, limits, validation and conflict rules are the ones in `src/lib/cloudCodec.ts`, `src/lib/cloudWorkspace.ts`, `src/lib/syncEngine.ts` and `firestore.rules`. Web and tablet clients that are already released must keep working against the same data, in both directions.

Changes arrive through a Firestore Listen stream (gRPC) on the `files` collection, so an idle app costs no polling:

- Table `remote` mirrors the id, revision, name and change time of every cloud manifest. The resume token is stored with it, so a restart or a reconnect receives only what changed.
- A reset from the server, or an existence filter that does not match the mirror, clears the mirror and lists again.
- While the stream is down, a pass lists the manifests over REST, at start, after each local change and every 5 minutes.
- The project disables single-field indexes on `files`, so an `updatedAt` range query is not possible. Listen and list do not need one.

Reads and writes of documents use REST. Large files are uploaded 6 chunks per commit, which stays below the 10 MiB request limit.

`tests/nativeCore.test.ts` runs the released web client and the native core against one Firestore emulator with the production rules. It needs `FIRESTORE_EMULATOR_HOST` and `NATIVE_CORE_DRIVER`, the path of the built `driver` example.

A file that is active or open is held: its remote change is deferred exactly as in `syncEngine.ts`. User-facing status text stays word for word the same as today.

## Web side

The page reaches the core through one Tauri command, `library`, accepted from the main window and from document windows (`window-N`). Opening, importing, signing in or out, launch requests and going home stay with the main window. A document window carries `officeWindow=<id>` in its address, because on macOS it reports the label of the window that opened it. `setOpenFiles` names that id as `holder`; library events reach these windows through a `BroadcastChannel`, and files from the operating system are taken by the main window only. The body is a little-endian `u32` header length, a JSON header `{op, ...fields, sizes}` and the raw sections (content, versions), so document JSON is never encoded twice.

- `nativeLibrary.ts`: framing, errors and the local flag that says the store is ready.
- `nativeWorkspace.ts`: the `WorkspaceStorage` and `SyncedWorkspace` interfaces over the core. Calls of one window run in order.
- `nativeImport.ts`: the one-time copy from IndexedDB. It runs before the app is drawn, sends drafts and every account, and publishes them in one transaction. Unsent edits win over the local copy, and content that JSON would change stops the import. IndexedDB is only read.
- `nativeSession.ts`: the core owns the session. The page gets it before Firebase starts, and web sign-in or sign-out is passed to the core.
- `nativeBoot.ts`: start order. Before the store is ready any failure keeps this session on IndexedDB. Once it is ready a failure shows a retry screen, because falling back would show old documents.
- Sign-in: only the main window's top page changes the native account. Tab frames follow it. While a web sign-in has not reached the core, `minh-office-native-sign-in` is set in local storage; it holds the native account at that moment, keeps the editor open and stops the next start from removing that sign-in while the native account is unchanged. The first empty account event after a start is never treated as a sign-out.
- Import: `pending.attempt` carries the revision of an upload that may already have reached the cloud, so the core recognises it as its own.
- Files opened during a handover are queued and passed to the process that takes over.
