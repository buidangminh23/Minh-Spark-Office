use crate::app::App;
use office_slide::{sound_wave, Cue};
use std::cell::{Cell, RefCell};

const SILENCE: &str = "none";
const IS_QUIET: bool = cfg!(test);

#[cfg(windows)]
mod voice {
    use std::ffi::c_void;
    use std::io;
    use std::ptr;

    const ASYNC: u32 = 0x1;
    const NO_DEFAULT: u32 = 0x2;
    const IN_MEMORY: u32 = 0x4;
    const LOOPS: u32 = 0x8;

    #[link(name = "winmm")]
    extern "system" {
        fn PlaySoundW(sound: *const c_void, module: *mut c_void, flags: u32) -> i32;
    }

    pub struct Voice {
        _wave: Vec<u8>,
    }

    impl Voice {
        pub fn start(wave: Vec<u8>, loops: bool) -> io::Result<Self> {
            let flags = ASYNC | NO_DEFAULT | IN_MEMORY | if loops { LOOPS } else { 0 };
            let is_playing = unsafe { PlaySoundW(wave.as_ptr().cast(), ptr::null_mut(), flags) } != 0;
            let voice = Self { _wave: wave };
            if is_playing { Ok(voice) } else { Err(io::Error::last_os_error()) }
        }
    }

    impl Drop for Voice {
        fn drop(&mut self) {
            unsafe { PlaySoundW(ptr::null(), ptr::null_mut(), 0) };
        }
    }
}

#[cfg(any(not(windows), test))]
mod process {
    use std::io;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    const LOOK: Duration = Duration::from_millis(15);
    #[cfg(not(windows))]
    const PLAYER: &str = if cfg!(target_os = "macos") { "/usr/bin/afplay" } else { "aplay" };

    pub struct Voice {
        path: PathBuf,
        is_over: Arc<AtomicBool>,
        player: Option<JoinHandle<()>>,
    }

    fn spawn(player: &str, path: &Path) -> io::Result<Child> {
        Command::new(player).arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    }

    fn wait(child: &mut Child, is_over: &AtomicBool) -> io::Result<bool> {
        loop {
            if is_over.load(Ordering::Relaxed) {
                child.kill()?;
                child.wait()?;
                return Ok(false);
            }
            if let Some(status) = child.try_wait()? {
                return Ok(status.success());
            }
            thread::sleep(LOOK);
        }
    }

    impl Voice {
        #[cfg(not(windows))]
        pub fn start(wave: Vec<u8>, loops: bool) -> io::Result<Self> {
            Self::with(PLAYER, &wave, loops)
        }

        pub fn with(player: &'static str, wave: &[u8], loops: bool) -> io::Result<Self> {
            let mut voice = Self { path: std::env::temp_dir().join(format!("office23-{}.wav", uuid::Uuid::new_v4())), is_over: Arc::default(), player: None };
            std::fs::write(&voice.path, wave)?;
            let mut child = spawn(player, &voice.path)?;
            let (path, is_over) = (voice.path.clone(), voice.is_over.clone());
            voice.player = Some(thread::spawn(move || {
                let mut played = wait(&mut child, &is_over);
                while loops && matches!(played, Ok(true)) {
                    played = spawn(player, &path).and_then(|mut child| wait(&mut child, &is_over));
                }
                if let Err(error) = played {
                    eprintln!("slide sound: {error}");
                }
            }));
            Ok(voice)
        }
    }

    impl Drop for Voice {
        fn drop(&mut self) {
            self.is_over.store(true, Ordering::Relaxed);
            if self.player.take().is_some_and(|player| player.join().is_err()) {
                eprintln!("slide sound: the player stopped badly");
            }
            if let Err(error) = std::fs::remove_file(&self.path) {
                eprintln!("slide sound: {error}");
            }
        }
    }
}

#[cfg(not(windows))]
use process::Voice;
#[cfg(windows)]
use voice::Voice;

#[derive(Default)]
pub(super) struct Speaker {
    voice: RefCell<Option<Voice>>,
    loops: Cell<bool>,
    #[cfg(test)]
    pub heard: RefCell<Vec<String>>,
}

impl Speaker {
    pub fn play(&self, sound: &str, loops: bool) {
        if sound == SILENCE {
            if self.loops.get() {
                self.stop();
            }
            return;
        }
        self.stop();
        self.loops.set(loops);
        #[cfg(test)]
        self.heard.borrow_mut().push(sound.to_owned());
        let Some(wave) = sound_wave(sound, loops).filter(|_| !IS_QUIET) else { return };
        match Voice::start(wave, loops) {
            Ok(voice) => _ = self.voice.replace(Some(voice)),
            Err(error) => eprintln!("slide sound: {error}"),
        }
    }

    #[cfg(test)]
    pub fn is_looping(&self) -> bool {
        self.loops.get()
    }

    pub fn stop(&self) {
        self.loops.set(false);
        self.voice.take();
    }
}

impl App {
    pub(super) fn hear_show(&self) {
        let cues = self.with_show(|show, _, _| show.running.take_cues(show.now())).unwrap_or_default();
        for Cue { sound, loops } in cues {
            self.slides_screen.speaker.play(&sound, loops);
        }
    }

    pub(super) fn hear_passing(&self) -> bool {
        let sound = self.with_deck(|deck| deck.document.passing(deck.view.slide()).sound).unwrap_or_default();
        self.slides_screen.speaker.play(&sound, false);
        !sound.is_empty() && sound != SILENCE
    }
}

#[cfg(test)]
mod tests {
    use super::process::Voice;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    const SLOW: Duration = Duration::from_secs(20);

    fn left() -> Vec<PathBuf> {
        let files = std::fs::read_dir(std::env::temp_dir()).unwrap().filter_map(|entry| Some(entry.ok()?.path()));
        files.filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("office23-")) && path.extension().is_some_and(|ending| ending == "wav")).collect()
    }

    #[test]
    fn a_player_process_ends_with_its_voice_and_leaves_no_file() {
        let before = left();
        let player = if cfg!(windows) { "where.exe" } else { "true" };
        let began = Instant::now();
        let voice = Voice::with(player, b"RIFF", true).unwrap();
        assert_eq!(left().len(), before.len() + 1);
        drop(voice);
        assert!(began.elapsed() < SLOW);
        assert_eq!(left(), before);
        assert!(Voice::with("no-such-player", b"RIFF", false).is_err());
        assert_eq!(left(), before);
    }
}
