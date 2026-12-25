# Patched dependencies

## glib 0.18.5

`glib/` is glib 0.18.5 exactly as published on crates.io (SHA-256
`233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5`) with one change: the fix for
[GHSA-wrw7-89jp-8q8g](https://github.com/advisories/GHSA-wrw7-89jp-8q8g) (RUSTSEC-2024-0429),
backported from gtk-rs-core commit
[`b5a4071`](https://github.com/gtk-rs/gtk-rs-core/commit/b5a4071e439bef2b5eea76c3aa25e5ae84839e34)
([gtk-rs-core#1343](https://github.com/gtk-rs/gtk-rs-core/pull/1343)). Its `Cargo.toml` also
allows compiler warnings, which Cargo hid for the crates.io copy and would otherwise print 34 times
per Linux build.

`VariantStrIter::impl_get` passed `&p` to `g_variant_get_child`, which writes a string pointer
through it. With optimizations the compiler keeps `p` null, so iterating the strings of an `as`
`Variant` dereferences a null pointer. The fix passes `&mut p`. glib 0.20 ships it; the 0.18 branch
never had a release with it.

Only the Linux build compiles glib. Tauri 2's Linux crates (tao, wry, muda, tray-icon, webkit2gtk,
libappindicator) require gtk 0.18, and gtk 0.18 requires glib 0.18. `src-tauri/Cargo.toml` points
`[patch.crates-io]` at this folder, so Cargo builds this copy instead of the crates.io one.

`tests/dependencyPatches.test.ts` fails when a crates.io glib older than 0.20 returns, when this
copy loses the fix, or when nothing needs this copy any more.

**Removing it:** once those crates depend on gtk 0.19 or later (glib 0.22), delete this folder and
the `[patch.crates-io]` entry, then run `cargo update -p glib`.

## softbuffer 0.4.8

`softbuffer/` is softbuffer 0.4.8 as published on crates.io (SHA-256
`aac18da81ebbf05109ab275b157c22a653bb3c12cf884450179942f81bcbf6c3`), without its benches and
development dependencies, and with a new macOS presentation in `src/backends/cg/`.

The published backend allocates a full frame for every present, wraps it in a `CGImage`, and lets
Core Animation copy it. On a 3420 x 1910 window that kept three 25 MB copies of the same picture:
the home screen used 99 to 119 MB and an open PDF 129 to 149 MB. `cg/frames.rs` draws into two
`IOSurface` frames that the window server shows without a copy. The frame that is off screen is
marked purgeable, so one frame counts towards the process, and the buffer age lets Slint repaint
only what changed. The same windows use 50 MB and 80 MB. The Windows and Linux backends are
unchanged.

**Removing it:** once a softbuffer release accepted by Slint presents through `IOSurface` on macOS,
delete this folder and its `[patch.crates-io]` entry, then run `cargo update -p softbuffer`.
