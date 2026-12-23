# Native home prototype

A Rust and Slint copy of the Office 23 home screen, built to compare its memory use and look with the WebKit version. It uses sample files only and never reads real documents, accounts or cloud data.

## Run

```bash
SLINT_BACKEND=winit-software cargo run --release
```

## Test

```bash
SLINT_EMIT_DEBUG_INFO=1 cargo test --release
```

## Screenshots

`NATIVE_HOME_SNAPSHOT=home.png` writes one frame and exits. Combine it with `NATIVE_HOME_VIEW` (0 home, 1 all, 2 starred, 3 trash, 10 to 13 one app), `NATIVE_HOME_GRID=1`, `NATIVE_HOME_SCROLL=<px>` and `NATIVE_HOME_MENU=create|filter|row`.

## Measured on 2026-12-23

| Machine | Prototype | Metric |
|---|---|---|
| MacBook Air M3, 2x screen | 79 to 81 MB | physical footprint |
| Windows 11 PC, 1x screen | 33.5 MB | private working set |

Use the software renderer. On Windows the GPU renderer used about 97 MB.
