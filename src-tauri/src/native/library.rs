use super::editor::Failure;
use office_core::{Core, CoreConfig, CoreError, Endpoints, FirebaseConfig, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FOLDER: &str = "library";
const FIREBASE_FILE: &str = "firebase.json";
const HOME_FILE: &str = "home.json";
const IDENTIFIER: &str = match option_env!("OFFICE_IDENTIFIER") {
    Some(identifier) => identifier,
    None => "com.minhspark.office",
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Firebase {
    pub api_key: String,
    pub project_id: String,
}

pub fn folder() -> Option<PathBuf> {
    Some(dirs::data_local_dir()?.join(IDENTIFIER).join(FOLDER))
}

pub fn home_file(folder: &Path) -> PathBuf {
    folder.join(HOME_FILE)
}

pub fn unavailable(error: CoreError) -> Failure {
    if folder().is_some_and(|folder| home_file(&folder).exists()) {
        return Failure::new("library/unavailable", error.code());
    }
    error.into()
}

pub fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let staged = path.with_extension("new");
    std::fs::write(&staged, bytes)?;
    std::fs::rename(&staged, path)
}

fn open(folder: PathBuf, firebase: Firebase) -> Result<Core> {
    let firebase = FirebaseConfig { api_key: firebase.api_key, project_id: firebase.project_id };
    Core::open(CoreConfig { data_dir: folder, firebase, endpoints: Endpoints::default() })
}

pub fn open_for_editor(firebase: Firebase) -> Result<Core> {
    let folder = folder().ok_or_else(|| CoreError::new("store/no-folder", "data directory"))?;
    std::fs::create_dir_all(&folder)?;
    let core = open(folder.clone(), firebase.clone())?;
    let file = folder.join(FIREBASE_FILE);
    if read_firebase(&folder).as_ref() != Some(&firebase) {
        let json = serde_json::to_vec(&firebase).map_err(|_| CoreError::new("internal", "library settings"))?;
        write(&file, &json)?;
    }
    Ok(core)
}

fn read_firebase(folder: &Path) -> Option<Firebase> {
    serde_json::from_slice(&std::fs::read(folder.join(FIREBASE_FILE)).ok()?).ok()
}

fn starts_at_home(folder: &Path) -> bool {
    std::fs::read(home_file(folder))
        .ok()
        .and_then(|json| serde_json::from_slice::<serde_json::Value>(&json).ok())
        .is_some_and(|settings| settings["startup"] == "home")
}

pub fn open_for_home(forced: bool) -> Option<Core> {
    let folder = folder()?;
    if !forced && !starts_at_home(&folder) {
        return None;
    }
    let core = open(folder.clone(), read_firebase(&folder)?).inspect_err(|error| eprintln!("library: {}", error.code())).ok()?;
    core.is_ready().unwrap_or(false).then_some(core)
}
