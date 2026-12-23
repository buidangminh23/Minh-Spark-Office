use crate::error::{CoreError, Result};
use crate::http::send;
use crate::model::{now_ms, Session, WebSession};
use crate::CoreConfig;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

const RENEW_BEFORE_MS: i64 = 5 * 60 * 1000;
const ENDED_SESSION: [&str; 5] = ["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN", "INVALID_GRANT_TYPE"];

#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    profile: Session,
    refresh_token: String,
    id_token: String,
    expires_at: i64,
}

#[derive(Default)]
struct State {
    epoch: u64,
    stored: Option<Stored>,
}

pub(crate) struct Auth {
    config: CoreConfig,
    path: PathBuf,
    state: Mutex<State>,
}

fn account_changed() -> CoreError {
    CoreError::new("cloud/account-changed", "session")
}

fn remove(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn required(value: &Value, key: &str) -> Result<String> {
    Some(text(value, key)).filter(|text| !text.is_empty()).ok_or_else(|| CoreError::new("auth/internal-error", key))
}

fn expiry(value: &Value, key: &str) -> i64 {
    now_ms() as i64 + text(value, key).parse::<i64>().unwrap_or(0) * 1000
}

fn auth_error(error: CoreError) -> CoreError {
    let reason = error.to_string();
    if ENDED_SESSION.iter().any(|ended| reason.contains(ended)) {
        CoreError::new("auth/user-token-expired", "session ended")
    } else {
        error
    }
}

impl Auth {
    pub fn open(config: &CoreConfig) -> Result<Self> {
        let path = config.data_dir.join("session.bin");
        let stored = match std::fs::read(&path) {
            Ok(sealed) => vault::open(&sealed).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        Ok(Self { config: config.clone(), path, state: Mutex::new(State { epoch: 0, stored }) })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn snapshot(&self) -> (u64, Option<Stored>) {
        let state = self.state();
        (state.epoch, state.stored.clone())
    }

    fn keep(&self, epoch: u64, stored: Stored) -> Result<()> {
        let mut state = self.state();
        if state.epoch != epoch {
            return Err(account_changed());
        }
        let bytes = serde_json::to_vec(&stored).map_err(|_| CoreError::new("auth/internal-error", "session"))?;
        vault::write(&self.path, &vault::seal(&bytes)?)?;
        if state.stored.as_ref().is_none_or(|current| current.profile.uid != stored.profile.uid) {
            state.epoch += 1;
        }
        state.stored = Some(stored);
        Ok(())
    }

    pub fn session(&self) -> Option<Session> {
        self.state().stored.as_ref().map(|stored| stored.profile.clone())
    }

    pub fn distrust_id_token(&self) {
        if let Some(stored) = self.state().stored.as_mut() {
            stored.expires_at = 0;
        }
    }

    pub fn clear(&self) -> Result<()> {
        let mut state = self.state();
        state.epoch += 1;
        state.stored = None;
        let removed = remove(&self.path);
        remove(&vault::staged(&self.path))?;
        removed
    }

    fn identity(&self, method: &str) -> String {
        format!("{}/v1/accounts:{method}?key={}", self.config.endpoints.identity, self.config.firebase.api_key)
    }

    async fn renew(&self, http: &reqwest::Client, refresh_token: &str) -> Result<Value> {
        let url = format!("{}/v1/token?key={}", self.config.endpoints.token, self.config.firebase.api_key);
        send(http.post(url).json(&json!({ "grant_type": "refresh_token", "refresh_token": refresh_token }))).await.map_err(auth_error)
    }

    pub async fn id_token(&self, http: &reqwest::Client, uid: &str) -> Result<String> {
        let (epoch, current) = self.snapshot();
        let current = current.filter(|stored| stored.profile.uid == uid).ok_or_else(account_changed)?;
        if current.expires_at - now_ms() as i64 > RENEW_BEFORE_MS {
            return Ok(current.id_token);
        }
        let renewed = self.renew(http, &current.refresh_token).await?;
        let stored = Stored { profile: current.profile, refresh_token: required(&renewed, "refresh_token")?, id_token: required(&renewed, "id_token")?, expires_at: expiry(&renewed, "expires_in") };
        let token = stored.id_token.clone();
        self.keep(epoch, stored)?;
        Ok(token)
    }

    pub async fn exchange_google_token(&self, http: &reqwest::Client, google_token: &str) -> Result<Session> {
        let (epoch, _) = self.snapshot();
        let body = json!({ "postBody": format!("id_token={google_token}&providerId=google.com"), "requestUri": "http://localhost", "returnIdpCredential": true, "returnSecureToken": true });
        let reply = send(http.post(self.identity("signInWithIdp")).json(&body)).await.map_err(auth_error)?;
        let profile = Session { uid: required(&reply, "localId")?, email: text(&reply, "email"), display_name: text(&reply, "displayName"), photo_url: text(&reply, "photoUrl") };
        self.keep(epoch, Stored { profile: profile.clone(), refresh_token: required(&reply, "refreshToken")?, id_token: required(&reply, "idToken")?, expires_at: expiry(&reply, "expiresIn") })?;
        Ok(profile)
    }

    pub async fn adopt(&self, http: &reqwest::Client, refresh_token: &str) -> Result<Session> {
        let (epoch, known) = self.snapshot();
        if let Some(stored) = known.filter(|stored| stored.refresh_token == refresh_token) {
            return Ok(stored.profile);
        }
        let renewed = self.renew(http, refresh_token).await?;
        let id_token = required(&renewed, "id_token")?;
        let reply = send(http.post(self.identity("lookup")).json(&json!({ "idToken": id_token }))).await.map_err(auth_error)?;
        let user = reply.get("users").and_then(|users| users.get(0)).ok_or_else(|| CoreError::new("auth/internal-error", "profile"))?;
        let profile = Session { uid: required(user, "localId")?, email: text(user, "email"), display_name: text(user, "displayName"), photo_url: text(user, "photoUrl") };
        self.keep(epoch, Stored { profile: profile.clone(), refresh_token: required(&renewed, "refresh_token")?, id_token, expires_at: expiry(&renewed, "expires_in") })?;
        Ok(profile)
    }

    pub async fn web_session(&self, http: &reqwest::Client) -> Result<Option<WebSession>> {
        let Some(uid) = self.session().map(|session| session.uid) else {
            return Ok(None);
        };
        match self.id_token(http, &uid).await {
            Err(error) if error.is(&["auth/user-token-expired"]) => return Err(error),
            _ => {}
        }
        Ok(self.snapshot().1.map(|stored| WebSession { profile: stored.profile, refresh_token: stored.refresh_token, id_token: stored.id_token, expires_at: stored.expires_at }))
    }
}

mod vault {
    use crate::error::Result;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    pub fn staged(path: &Path) -> PathBuf {
        path.with_extension("new")
    }

    pub fn write(path: &Path, bytes: &[u8]) -> Result<()> {
        let staged = staged(path);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&staged)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&staged, path)?;
        Ok(())
    }

    #[cfg(not(windows))]
    pub fn seal(bytes: &[u8]) -> Result<Vec<u8>> {
        Ok(bytes.to_vec())
    }

    #[cfg(not(windows))]
    pub fn open(bytes: &[u8]) -> Result<Vec<u8>> {
        Ok(bytes.to_vec())
    }

    #[cfg(windows)]
    pub fn seal(bytes: &[u8]) -> Result<Vec<u8>> {
        protect(bytes, true)
    }

    #[cfg(windows)]
    pub fn open(bytes: &[u8]) -> Result<Vec<u8>> {
        protect(bytes, false)
    }

    #[cfg(windows)]
    fn protect(bytes: &[u8], seal: bool) -> Result<Vec<u8>> {
        use crate::error::CoreError;
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::Foundation::LocalFree;
        use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
        let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr().cast_mut() };
        let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let succeeded = unsafe {
            if seal {
                CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            } else {
                CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            }
        };
        if succeeded == 0 {
            return Err(CoreError::new("auth/vault", "protect"));
        }
        unsafe {
            let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(output.pbData.cast());
            Ok(result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Endpoints, FirebaseConfig};

    fn stored(uid: &str) -> Stored {
        let profile = Session { uid: uid.to_owned(), email: String::new(), display_name: String::new(), photo_url: String::new() };
        Stored { profile, refresh_token: format!("refresh-{uid}"), id_token: "id".to_owned(), expires_at: 0 }
    }

    fn auth(directory: &Path) -> Auth {
        let firebase = FirebaseConfig { api_key: "key".to_owned(), project_id: "demo".to_owned() };
        Auth::open(&CoreConfig { data_dir: directory.to_owned(), firebase, endpoints: Endpoints::default() }).unwrap()
    }

    #[test]
    fn a_reply_that_arrives_after_sign_out_or_a_new_sign_in_is_dropped() {
        let directory = tempfile::tempdir().unwrap();
        let auth = auth(directory.path());
        let (before, _) = auth.snapshot();
        auth.keep(before, stored("ana")).unwrap();
        let (signed_in, _) = auth.snapshot();
        auth.keep(signed_in, stored("ana")).unwrap();
        assert!(auth.keep(before, stored("old")).unwrap_err().is(&["cloud/account-changed"]));
        assert_eq!(auth.session().unwrap().uid, "ana");
        auth.clear().unwrap();
        assert!(auth.keep(signed_in, stored("ana")).is_err());
        assert!(auth.session().is_none());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[test]
    fn sign_out_removes_a_token_left_by_an_interrupted_write() {
        let directory = tempfile::tempdir().unwrap();
        let auth = auth(directory.path());
        std::fs::write(directory.path().join("session.new"), "token").unwrap();
        auth.clear().unwrap();
        assert!(!directory.path().join("session.new").exists());
    }
}
