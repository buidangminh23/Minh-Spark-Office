use crate::LOOK_EVERY;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::core::{w, Result, HSTRING, PCWSTR};
use windows::Win32::Media::Speech::{ISpObjectToken, ISpObjectTokenCategory, ISpVoice, SpObjectTokenCategory, SpVoice, SPF_ASYNC, SPF_IS_NOT_XML, SPF_PURGEBEFORESPEAK, SPRS_DONE, SPVOICESTATUS};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

const VOICE_LISTS: [PCWSTR; 2] = [w!("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices"), w!("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech\\Voices")];
const VIETNAMESE: PCWSTR = w!("Language=42A");

struct Com;

impl Com {
    fn enter() -> Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn voice_in(list: PCWSTR) -> Result<Option<ISpObjectToken>> {
    let mut token = None;
    unsafe {
        let category: ISpObjectTokenCategory = CoCreateInstance(&SpObjectTokenCategory, None, CLSCTX_ALL)?;
        category.SetId(list, false)?;
        category.EnumTokens(VIETNAMESE, None)?.Next(1, &mut token, None)?;
    }
    Ok(token)
}

fn is_done(voice: &ISpVoice) -> Result<bool> {
    let mut status = SPVOICESTATUS::default();
    unsafe { voice.GetStatus(&mut status, std::ptr::null_mut())? };
    Ok(status.dwRunningState == SPRS_DONE.0 as u32)
}

fn open_voice(usual: &dyn Fn()) -> Result<ISpVoice> {
    let voice: ISpVoice = unsafe { CoCreateInstance(&SpVoice, None, CLSCTX_ALL)? };
    match VOICE_LISTS.into_iter().find_map(|list| voice_in(list).ok().flatten()) {
        Some(token) => unsafe { voice.SetVoice(&token)? },
        None => usual(),
    }
    Ok(voice)
}

fn play(voice: &ISpVoice, text: &str, stopped: &AtomicBool) -> Result<()> {
    let text = HSTRING::from(text);
    unsafe { voice.Speak(&text, (SPF_ASYNC.0 | SPF_IS_NOT_XML.0) as u32, None)? };
    while !is_done(voice)? {
        if stopped.load(Ordering::Relaxed) {
            return unsafe { voice.Speak(PCWSTR::null(), SPF_PURGEBEFORESPEAK.0 as u32, None) };
        }
        std::thread::sleep(LOOK_EVERY);
    }
    Ok(())
}

pub fn speak(text: &str, stopped: &AtomicBool, usual: &dyn Fn()) -> std::result::Result<(), String> {
    let read = || {
        let _com = Com::enter()?;
        play(&open_voice(usual)?, text, stopped)
    };
    read().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{open_voice, play, Com};
    use std::cell::Cell;
    use std::sync::atomic::AtomicBool;
    use std::time::{Duration, Instant};

    #[test]
    #[ignore = "needs a signed-in desktop with an audio device"]
    fn the_voice_reads_to_the_end_and_stops_when_asked() {
        let _com = Com::enter().unwrap();
        let usual = Cell::new(false);
        let voice = open_voice(&|| usual.set(true)).unwrap();
        unsafe { voice.SetVolume(0).unwrap() };
        let started = Instant::now();
        play(&voice, "Xin chào. Một hai ba.", &AtomicBool::new(false)).unwrap();
        let whole = started.elapsed();
        let started = Instant::now();
        play(&voice, &"Một câu rất dài. ".repeat(60), &AtomicBool::new(true)).unwrap();
        println!("usual voice: {}, whole: {whole:?}, stopped after {:?}", usual.get(), started.elapsed());
        assert!(whole > Duration::from_millis(500) && started.elapsed() < Duration::from_secs(1));
    }
}
