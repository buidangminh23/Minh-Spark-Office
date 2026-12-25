#[cfg(windows)]
#[path = "windows.rs"]
mod system;
#[cfg(unix)]
#[path = "unix.rs"]
mod system;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const LOOK_EVERY: Duration = Duration::from_millis(80);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    UsualVoice,
    Finished,
    Failed(String),
}

pub struct Speech {
    stopped: Arc<AtomicBool>,
}

impl Speech {
    pub fn start(text: String, tell: impl Fn(Event) + Send + 'static) -> std::io::Result<Self> {
        let stopped = Arc::new(AtomicBool::new(false));
        let flag = stopped.clone();
        std::thread::Builder::new().name("office-speech".to_owned()).spawn(move || {
            let outcome = system::speak(&text, &flag, &|| tell(Event::UsualVoice));
            if !flag.load(Ordering::Relaxed) {
                tell(outcome.map_or_else(Event::Failed, |()| Event::Finished));
            }
        })?;
        Ok(Self { stopped })
    }
}

impl Drop for Speech {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{Event, Speech};
    use std::sync::mpsc::channel;
    use std::time::{Duration, Instant};

    #[test]
    #[ignore = "plays sound on this machine"]
    fn a_short_sentence_is_read_to_its_end() {
        let (send, events) = channel();
        let started = Instant::now();
        let speech = Speech::start("Xin chào. Một hai ba.".to_owned(), move |event| drop(send.send(event))).unwrap();
        let heard: Vec<Event> = events.iter().take_while(|event| *event != Event::Finished).collect();
        drop(speech);
        println!("{heard:?} {:?}", started.elapsed());
        assert!(heard.iter().all(|event| *event == Event::UsualVoice) && started.elapsed() > Duration::from_millis(500));
    }

    #[test]
    #[ignore = "plays sound on this machine"]
    fn dropping_the_speech_ends_it_without_an_event() {
        let (send, events) = channel();
        let speech = Speech::start("Một câu rất dài. ".repeat(60), move |event| drop(send.send(event))).unwrap();
        std::thread::sleep(Duration::from_secs(1));
        drop(speech);
        let started = Instant::now();
        assert!(events.iter().all(|event| event == Event::UsualVoice));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
