use office_home::remote;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

const FEED: &str = "https://office.minhspark.com/updates/latest.json";
const FIRST_CHECK: Duration = Duration::from_secs(10);
const CHECK_EVERY: Duration = Duration::from_secs(15 * 60);
const MAX_JITTER_SECONDS: u32 = 60;
const OFFER_EVERY: Duration = Duration::from_secs(60);
const IDLE_BEFORE_UPDATE: Duration = Duration::from_secs(60);
const RETRY_AFTER: Duration = Duration::from_secs(60 * 60);
const ATTEMPT_FILE: &str = "update-attempt";

fn parts(version: &str) -> Option<[u64; 3]> {
    let mut numbers = version.trim().split('.').map(str::parse);
    let parsed = [numbers.next()?.ok()?, numbers.next()?.ok()?, numbers.next()?.ok()?];
    numbers.next().is_none().then_some(parsed)
}

fn platform() -> String {
    let system = if cfg!(target_os = "macos") { "darwin" } else { std::env::consts::OS };
    format!("{system}-{}", std::env::consts::ARCH)
}

fn newer(feed: &Value, current: &str, platform: &str) -> Option<String> {
    let version = feed["version"].as_str()?;
    let offered = feed["platforms"].as_object()?.keys().any(|name| name.starts_with(platform));
    (offered && parts(version)? > parts(current)?).then(|| version.to_owned())
}

fn tried_recently(file: &Path) -> bool {
    std::fs::metadata(file).and_then(|meta| meta.modified()).is_ok_and(|time| time.elapsed().map_or(true, |age| age < RETRY_AFTER))
}

fn offer(version: &str, attempt: &Path, automatic: bool) {
    let idle = (automatic && !tried_recently(attempt)).then_some(IDLE_BEFORE_UPDATE);
    let attempt = attempt.to_owned();
    remote::offer_update(version.to_owned(), idle, move || {
        if let Err(error) = std::fs::write(attempt, b"") {
            eprintln!("update: {}", error.kind());
        }
    });
}

fn watch(attempt: &Path, automatic: bool) {
    std::thread::sleep(FIRST_CHECK);
    loop {
        let found = office_core::get_json(FEED).ok().and_then(|feed| newer(&feed, env!("CARGO_PKG_VERSION"), &platform()));
        if let Some(version) = found {
            loop {
                offer(&version, attempt, automatic);
                std::thread::sleep(OFFER_EVERY);
            }
        }
        let jitter = uuid::Uuid::new_v4().as_fields().0 % MAX_JITTER_SECONDS;
        std::thread::sleep(CHECK_EVERY + Duration::from_secs(u64::from(jitter)));
    }
}

pub fn follow(folder: PathBuf, automatic: bool) {
    let attempt = folder.join(ATTEMPT_FILE);
    let started = std::thread::Builder::new().name("office-updates".to_owned()).spawn(move || watch(&attempt, automatic));
    if let Err(error) = started {
        eprintln!("update: {}", error.kind());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_newer_build_for_this_computer_is_offered() {
        let feed = json!({ "version": "0.3.10", "platforms": { "darwin-aarch64": {}, "windows-x86_64-nsis": {} } });
        assert_eq!(newer(&feed, "0.3.9", "windows-x86_64").as_deref(), Some("0.3.10"));
        assert_eq!(newer(&feed, "0.3.10", "windows-x86_64"), None);
        assert_eq!(newer(&feed, "0.3.9", "linux-x86_64"), None);
        assert_eq!(newer(&json!({ "version": "abc", "platforms": { "linux-x86_64": {} } }), "0.3.9", "linux-x86_64"), None);
    }
}
