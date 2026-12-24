mod actions;
mod app;
mod desk;
mod doc;
mod drafts;
mod library;
mod messages;
mod pdf;
mod prefs;
mod sheet;
mod slide;
pub mod remote;
pub mod sample;
mod snapshot;
mod text;

pub use actions::MAX_REQUESTS;
pub use app::{App, Launch};
pub use prefs::Preferences;
pub use desk::Recovery;

use office_core::Core;
use slint::ComponentHandle;
use std::{error::Error, rc::Rc, time::Duration};

slint::include_modules!();

const CSS_LINE_HEIGHT: f32 = 1.5;
const SEGOE_UI_NATURAL_LINE_HEIGHT: f32 = 1.33;

pub struct Options {
    pub core: Core,
    pub preferences: Preferences,
    pub version: String,
    pub launch: Launch,
    pub recovery: Recovery,
    pub auto_save_changed: Box<dyn Fn(bool)>,
    pub shown: Box<dyn FnOnce()>,
}

fn build(options: Options, threaded: bool) -> Result<Rc<App>, slint::PlatformError> {
    let home = Home::new()?;
    if !cfg!(target_os = "macos") {
        home.set_shortcut("Ctrl K".into());
        home.global::<Theme>().set_apple(false);
        home.global::<Theme>().set_leading(CSS_LINE_HEIGHT / SEGOE_UI_NATURAL_LINE_HEIGHT);
    }
    home.global::<Shell>().set_version(options.version.into());
    let app = App::new(home, options.core, &options.preferences, options.launch, threaded);
    app.keep_documents(options.preferences.auto_save, options.auto_save_changed, options.recovery);
    actions::connect(&app);
    Ok(app)
}

pub fn run(mut options: Options) -> Result<(), Box<dyn Error>> {
    let shown = std::mem::replace(&mut options.shown, Box::new(|| {}));
    let app = build(options, true)?;
    let subscription = app.follow_core();
    snapshot::schedule(&app.home);
    app.home.window().set_maximized(!snapshot::requested());
    slint::Timer::single_shot(Duration::ZERO, shown);
    let ended = app.home.run();
    drop(subscription);
    app::close();
    Ok(ended?)
}

#[cfg(test)]
mod tests;
