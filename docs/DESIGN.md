# Design principles: Office 23

## Fixed UI decisions

- Scroll areas show Excel-style scrollbars: an always visible light track, a rounded grey thumb, arrow buttons, 16 px wide (see `src/index.css`).
- Do not use `scrollbar-width: thin` or `scrollbar-color` on new scroll areas, and no thin auto-hiding scrollbars. The style strip and status bar keep their hidden scrollbar.
- Column auto-fit on Tab or Enter only widens, never shrinks; it skips merged and wrapped cells and does nothing on Esc (`src/editors/sheet/autoFitColumn.ts`).
- No accent stripe on one side of a card, row, selected item or callout. Use a dot, a text tag, a tinted background or a uniform 1 px border.
- Settings contains a Sign out button with the current account when the app has sign-in.
- Product marks use the approved logo images in `public/logos/` through `SuiteLogo` and `suiteLogos` (`src/lib/suiteBranding.ts`). Keep the artwork unchanged (README).
- The "23" brand mark is always the approved image, never digits coloured with CSS.
- The Android app runs immersive with system bars hidden, re-applied on resume and focus; verify on a real device.

## Updates and install experience

- Desktop apps check for updates at startup and every 15 minutes and offer a manual check (README).
- Updates show real download progress, verify the signature and save the open document before restarting. A failed save or install returns the user to editing (README).
- A downloaded update never installs during a slideshow; tabs are saved first (CHANGELOG).
- macOS instructions put the `curl` installer first and the DMG second.

## Cross-platform rules

- Web and desktop apps stay in step, and data is shared between them.
- macOS file opening advertises alternate handlers and shows Finder instructions; Windows offers a button to open Default Apps settings (README).
- Window close and app quit wait for a successful local save (README).

## Performance budgets

- 60 fps and no UI blocking longer than 50 ms.
- Web: LCP at most 2.5 s, INP at most 200 ms, CLS at most 0.1, measured.
- Lazy-load rarely used screens, except where it was decided not to, such as `DocEditor`.
- Record installer size, bundle size and memory in release notes; explain growth above 10%.
- Native home target: the whole app under 100 MB at the home screen after 10 idle minutes on macOS and Windows (docs/native-home/contract.md, feature branch).

## Accessibility and states

- Check image alt text, contrast and keyboard use before launch.

## Script and file conventions

- Shell scripts use LF line endings, enforced by `.gitattributes` and `tests/shellScripts.test.ts`.
- In `install-macos.sh`, brace variables that sit next to non-ASCII text.
- `scripts/`, `package.json` and `.github/workflows/ci.yml` define the checks: type check, unit tests, lint and web build (CI).

## Verifying UI work

- Screenshot new screens and layout changes and get approval before release.
- Test document files by opening them with Office 23 itself.
