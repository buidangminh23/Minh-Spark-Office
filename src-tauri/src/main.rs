#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(desktop)]
    if std::env::args_os().any(|argument| argument == "--home") {
        if let Err(error) = office_home::run() {
            eprintln!("home: {error}");
            std::process::exit(1);
        }
        return;
    }
    minh_spark_office_lib::run();
}
