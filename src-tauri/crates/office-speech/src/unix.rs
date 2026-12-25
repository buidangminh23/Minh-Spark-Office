use crate::LOOK_EVERY;
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
const LISTER: &str = "/usr/bin/say";
#[cfg(target_os = "macos")]
const LANGUAGE: &str = " vi_VN ";

#[cfg(target_os = "macos")]
fn vietnamese_voice() -> Option<String> {
    let listed = Command::new(LISTER).args(["-v", "?"]).output().ok()?;
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    listed.lines().find_map(|line| line.split_once(LANGUAGE)).map(|(name, _)| name.trim().to_owned())
}

#[cfg(target_os = "macos")]
fn reader(usual: &dyn Fn()) -> Result<Child, String> {
    let mut command = Command::new(LISTER);
    match vietnamese_voice() {
        Some(voice) => drop(command.args(["-v", &voice])),
        None => usual(),
    }
    command.args(["-f", "-"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
fn reader(_: &dyn Fn()) -> Result<Child, String> {
    let start = |program: &&str| Command::new(program).args(["-v", "vi", "--stdin"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
    ["espeak-ng", "espeak"].iter().find_map(start).ok_or_else(|| "espeak-ng is not installed".to_owned())
}

pub fn speak(text: &str, stopped: &AtomicBool, usual: &dyn Fn()) -> Result<(), String> {
    let mut child = reader(usual)?;
    let input = child.stdin.take();
    std::thread::scope(|scope| {
        scope.spawn(move || input.map(|mut input| input.write_all(text.as_bytes())));
        loop {
            if stopped.load(Ordering::Relaxed) {
                child.kill().and_then(|()| child.wait()).map_err(|error| error.to_string())?;
                return Ok(());
            }
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                return if status.success() { Ok(()) } else { Err(status.to_string()) };
            }
            std::thread::sleep(LOOK_EVERY);
        }
    })
}
