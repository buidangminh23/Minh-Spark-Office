fn main() {
    let is_debug = std::env::var("PROFILE").is_ok_and(|profile| profile == "debug");
    let config = slint_build::CompilerConfiguration::new().with_debug_info(is_debug);
    slint_build::compile_with_config("ui/home.slint", config).expect("home.slint must compile");
}
