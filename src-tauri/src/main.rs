#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(desktop)]
    minh_spark_office_lib::start();
    #[cfg(mobile)]
    minh_spark_office_lib::run();
}
