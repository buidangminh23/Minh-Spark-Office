use std::ffi::CStr;

const X11: [&CStr; 7] =
    [c"libX11.so.6", c"libX11-xcb.so.1", c"libxcb.so.1", c"libXcursor.so.1", c"libXi.so.6", c"libxkbcommon.so.0", c"libxkbcommon-x11.so.0"];
const WAYLAND: [&CStr; 2] = [c"libwayland-client.so.0", c"libxkbcommon.so.0"];

fn is_set(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|value| !value.is_empty())
}

fn loads(library: &CStr) -> bool {
    let handle = unsafe { libc::dlopen(library.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
    if handle.is_null() {
        eprintln!("home: {} is missing, opening the web interface", library.to_string_lossy());
        return false;
    }
    true
}

pub fn supported() -> bool {
    let wayland = is_set("WAYLAND_DISPLAY") || is_set("WAYLAND_SOCKET");
    let needed: &[&CStr] = if wayland { &WAYLAND } else { &X11 };
    needed.iter().all(|library| loads(library))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_library_that_is_not_installed_is_reported_instead_of_crashing() {
        assert!(loads(c"libc.so.6"));
        assert!(!loads(c"libminh-spark-missing.so.0"));
    }
}
