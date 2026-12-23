# Changelog

## Unreleased

- fix(auth): desktop sign-in needs the six-digit pairing code shown in the app; older apps must update before signing in
- fix(security): HTTPS redirect and HSTS, public bucket reads limited to release folders, invite mail sent once per invite with a daily cap, invites stop working when the inviter loses the role
- fix(deps): serde_json 1.0.157, patched unzipper and websocket-driver
- fix(app): a render error shows a reload screen instead of a blank page, and the desktop window can still close
- fix(live): shared documents keep a local recovery copy when a save fails
- fix(sync): the macOS app no longer grows by gigabytes when a cloud document is larger than about 126 MB; such documents now download, and one unreadable document no longer restarts the whole sync every minute
- fix(stability): xlsx worker timeout, Sheets start failure message with retry, safer sync outbox, exit saves every open editor
- fix(import): legacy DOC/PPT and ODT, RTF, EPUB, ODP, PPSX, POTX open by converting first; XLSB and ODS open directly
- fix(pdf): editable OCR straightens tilted scans, ignores a scanner's hidden text layer and keeps one font size per paragraph, so recognized text no longer overlaps
- feat(import): open XLA, XLAM, XLK, XLM, XLW, XLSHTML and XLTHTML in 23 Sheets, and show the details of IQY, ODC and XLL files without connecting or running them
- feat(sheets): VBA projects in XLS, XLA and XLSB files are read and kept when exporting to XLSM
- fix(sheets): CSV open types grouped numbers, percentages and dates and detects UTF-16 and Windows-1258; CSV export round-trips numbers
- fix(pdf): the 23 PDF card creates a real blank A4 page
- fix(docs): RTF export keeps heading alignment, table cell formatting and list start
- feat(settings): interface density applies inside the editors
- feat(i18n): English strings for Slides, Teams, document tabs and dialogs
- feat(npm): the npx installer picks the RPM on dnf and zypper systems

## 0.3.19

- fix(deploy): include template content build modules on Vercel
- feat(deploy): serve the site from a Cloudflare Worker with R2 for large files
- feat(deploy): serve office.minhspark.com from the Cloudflare Worker
- fix(pdf): load pdf.js wasm decoders so CCITT fax scans render

## 0.3.18

- feat(mos): add 90 version-separated MOS 2016, 2019, and 365 exam sets
- feat(content): update MOS exams and templates independently of app releases

## 0.3.17

- fix(auth): same-origin redirect sign-in on touch browsers and maximize desktop window
- fix(home): hide the app download button in every installed app

## 0.3.16

- feat(android): build Office 23 as a native Android app
- Merge branch 'android-app'
- fix(android): build from main and use the Office 23 launcher icon
- feat(android): run full screen with system bars hidden
- feat(auth): one-step Google sign-in with a redesigned login screen
- fix(release): keep src-tauri/gen out of the Linux source bundle

## 0.3.15

- Keep open document tabs across restarts, including the restart after an automatic update: when sign-in finished after the workspace loaded, the app saved an empty tab list over the real one and reopened on the home screen.

## 0.3.14

- PDFs opened in a tab no longer ask "Mở lại thay đổi chưa lưu?" when nothing changed: the comparison ignores the page count and an empty comment list that the viewer adds on its own, and a copy is no longer kept while the content matches the saved file.

## 0.3.13

- Fix automatic updates in the desktop app: a downloaded update now installs by itself even when documents are open, once you have not typed or clicked for 2 minutes (never during a slideshow). It saves every open tab first and reopens them after the restart. Before, any open tab (and tabs are restored at every start) kept the update waiting forever. "Để sau" now postpones for 30 minutes instead of until the app is closed.

## 0.3.12

- Fix document tabs that spun on the loading screen forever: the "Mở lại thay đổi chưa lưu?" question was drawn underneath the loading screen, so the tab waited for an answer nobody could see. The loading screen now sits below dialogs.
- Stop asking about unsaved changes that are identical to the saved file (for example a copy kept while the app updated); the copy is dropped and the file opens straight away.
- The desktop app no longer starts the Google sign-in popup helper, which it never uses (desktop sign-in goes through the browser); on macOS this removed an iframe load from every start and every tab.

## 0.3.11

- Open the web app faster: Settings and shared team documents (with their live-sync and cloud libraries) now load only when opened, so the first-screen script drops from 1.5 MB to 472 KB (147 KB compressed).

## 0.3.10

- Desktop builds for every common system: macOS now ships for Intel Macs as well as Apple Silicon (`macos-x64` DMG and in-app updates; the curl installer picks the right one), and Linux adds an RPM package for Fedora and openSUSE next to DEB and AppImage, also updatable in the app.
- The web app tells an open tab when a newer version is live ("Tải lại") instead of staying on the old build until the next reload.
- Load about 2.6 MB less on the first screen: the suite logos and app icon are served as small WebP files (the artwork is unchanged), and the browser tab icon is a 64 px PNG. Lighthouse page weight went from 3.6 MB to 1.0 MB.
- Update the `url` and `cookie` Rust crates for RUSTSEC-2026-0592 and RUSTSEC-2026-0594.

## 0.3.9

- feat(site): redesign intro and product pages with full feature tour
- feat(site): show the app on laptop, tablet and phone frames in the hero
- design: render the Office 23 device showcase with real screen captures
- feat(site): real device photos with crisp app screens and product feature lists
- fix(site): show the full Office 23 logo on the open-files page
- fix(site): drop the white gap in the desk photo and the white tile behind the Apple logo
- feat(home): add 12 GenZ group-presentation slide templates
- feat(slides): import entrance animations and named morph pairs from pptx
- Merge codex/office-device-render, keeping the live hero photo

## 0.3.8

- feat(mos): add integrated MOS exam prep with authentic Certiport runner
- feat(mos): add version-authentic 2016/2019/365 UIs, 180-task banks, and local exam pack importer
- feat(mos): elevate UI with hero preview, 180 step-by-step solutions, and choreographed animations
- style(mos): switch entire MOS UI to bright light theme and remove accent card borders
- merge: MOS exam prep into main
- fix(slides): read PPT Master chart numbers that carry a unit
- fix(mos): show app dialogs and toasts above the exam runner
- test(mos): check layer order without a hand-escaped regex

## 0.3.7

- fix(updater): relaunch on Linux after installing an update

## 0.3.6

- feat(slides): PPT Master deck generator with 18 styles and 5 modes
- test(slides): cover PPT Master planner and fix decimal-comma chart values

## 0.3.5

- wip: shared watermark helpers
- feat: full watermark for Docs export, Slides and Sheets
- feat: watermarks for Sheets xlsx export and PDF pages

## 0.3.4

- feat: AutoSave switch, co-editing fixes for Slides and a richer invite email

## 0.3.3

- feat(teams): open Shared documents first and warn before publishing a template

## 0.3.2

- fix(release): refuse to ship a desktop build without Firebase sign-in config

## 0.3.1

- feat(teams): open co-editing to every member and email invites directly

## 0.3.0

- fix(convert): stop layout engine hangs and repair engine xlsx output for Excel

## 0.2.91

- fix(deploy): accept layout engine isolation route on Vercel
- fix(convert): keep scans intact with a hidden text layer and size accented PPTX text
- fix(sheets): keep original workbook parts on save and steady form buttons
- feat(office): keep the original Word and PowerPoint file when nothing changed and merge edited slides into it
- feat(docs): keep untouched Word blocks from the original file when exporting an edited document
- fix(macos): rename legacy Minh Spark Office.app bundle to Office 23.app

## 0.2.90

- feat: preserve Office layouts and form content with a bundled conversion engine
- feat: complete format conversion routes and align batch controls
- feat: complete open document, web and data conversions

## 0.2.89

- build(web): include the sheet renderer patch in Vercel deployments
- feat(home): add Linux and platform logos to the download menu
- fix(home): show the approved download menu on desktop as well

## 0.2.88

- fix(sheets): match Excel font metrics and fit wrapped text in fixed rows
- build: apply sheet renderer compatibility before tests
- fix(sheets): inset wrapped text and measure row heights on open

## 0.2.87

- feat: add npx installer package and self-hosted badges (#2)
- docs: add npm version badge to README
- fix(sheets): fit wrapped text when opening Excel workbooks
- fix(slides): preserve stacked charts, XY series, table styles and text links
- fix(sheets): give wrapped cell text more line spacing and padding

## 0.2.86

- feat(ocr): rebuild scans as editable PDF text while retaining page artwork
- merge: retain latest PDF tools and slide conversion with editable OCR

## 0.2.85

- fix(convert): keep slide layout when converting PDF to editable PowerPoint

## 0.2.84

- fix(ocr): connect PDF text extraction and enable VietOCR across web conversions
- feat(pdf): give every ribbon tab its own working tools

## 0.2.83

- test(ocr): resolve tesseract packages through Node instead of a fixed path
- feat(ocr): read Vietnamese scans with VietOCR in the desktop app

## 0.2.82

- feat(parts): redesign merge and split with page previews and naming

## 0.2.81

- fix(web): show a white Apple logo on blue download buttons
- fix(home): center the Office word over the 23 mark in the sidebar brand
- docs(web): refresh intro and download page screenshots for Office 23

## 0.2.80

- fix(stats): keep intro page counters visible when Firestore is slow
- fix(deps): build the Linux app against glib with the VariantStrIter fix

## 0.2.79

- feat(seo): add landing pages for slides, PDF and opening Office files

## 0.2.78

- feat(seo): lead search signals with the Office 23 brand

## 0.2.77

- Rebrand to Office 23: new cube logo and app icon, the suite apps become 23 Docs, 23 Sheets, 23 Slides, 23 PDF, 23 Photos and 23 AI. The installed app is renamed after updating: Windows keeps the existing install folder and replaces the old Start menu and desktop shortcuts, the macOS curl installer replaces "Minh Spark Office.app" with "Office 23.app". The Linux package keeps its old name so updates install over it.

## 0.2.76

- feat(slides): render live slide content in thumbnails

## 0.2.75

- fix: avoid replaying document arguments on Windows restart

## 0.2.74

- fix: recover document tabs from failed or stalled loading
- fix: serve desktop editor modules correctly and open queued files in tabs

## 0.2.73

- feat(sheets): show Excel form buttons, auto-enable macros and fix indexed fill colours
- feat: remove the Claude and ChatGPT add-in buttons
- feat(sheets): keep workbook pictures, names and validations, run more VBA and add Excel-style scrollbars
- feat(ui): use the sheet-style horizontal scrollbar in Docs and Slides

## 0.2.72

- feat(settings): rename the first theme group to "Mặc định" and tie the colour panel to "Màu của bạn"

## 0.2.71

- feat(tips): add a Tips pane before Minh AI in Docs, Sheets and Slides
- fix(desktop): open app windows inside the app instead of the browser
- fix(docs): align large ribbon dropdowns with neighbouring buttons
- feat(slides): press and hold a thumbnail to drag slides into a new order

## 0.2.70

- Fix the app freezing after sitting idle: cloud sync no longer calls `ReadableStreamDefaultReader.releaseLock()`, which can deadlock WebKit's garbage collector on macOS and leave the whole window unclickable.
- Share from the editors: the Docs "Chia sẻ" button opens the Share pane directly, and Docs, Sheets and PDF can send the current file to a team in one click.
- Team invite links always point to office.minhspark.com, also when sent from the desktop app, and "Ứng dụng email" works there.
- Viewers see the published content of a shared document instead of a blank page, and editors take over the first setup when nobody else is online.
- Teams can share PDF files (members open their own copy), and shared files may be as large as personal cloud files (up to 256 MB compressed).
- Show errors from the "Lời mời dành cho bạn" list and retry it, and leave room for clock differences when creating invites.

## 0.2.69

- Merge remote-tracking branch 'origin/main' into claude/group-feature-template-sharing-57455c

## 0.2.68

- feat(teams): live co-editing for shared Minh Sheets and Minh Slides
- Merge remote-tracking branch 'origin/main' into claude/group-feature-template-sharing-57455c
- fix(updater): never freeze on install; time out saves and show progress at once

## 0.2.67

- fix(teams): defer live state updates out of the editor render
- Merge remote-tracking branch 'origin/main' into claude/group-feature-template-sharing-57455c

## 0.2.66

- fix(tabs): keep document tabs on their editor, add a back button, widen the Design style gallery
- fix(teams): make live co-editing connect reliably and keep shared tabs
- Merge origin/main into the team feature branch

## 0.2.65

- feat(slides): full PowerPoint ribbon parity and presentation recording with camera
- fix(slides): keep the font size box at ribbon row height

## 0.2.64

- feat(teams): add team tab UI, invites and live Docs co-editing
- Merge remote-tracking branch 'origin/main' into claude/continue-2745af

## 0.2.63

- Stop intermittent sync errors: a single network hiccup no longer turns the status red; failures retry with growing delays and only show after several in a row.
- Recognise a save that reached the cloud before its reply was lost, instead of reporting a conflict with yourself or making a conflict copy.
- Starring, renaming or opening a file from Home while it is open in a tab no longer creates a conflict copy or undoes the star.
- Opening a file no longer re-uploads the whole document and its version history.
- Reconnect the live update listener after it drops, so changes from other devices keep arriving.
- Run cloud sync once per window instead of once per open tab, and keep the sign-in session in one place so tabs no longer see a momentary sign-out.
- Retry reads of a file that another device is saving instead of reporting it as damaged, and keep a file that is too large from blocking the rest.

## 0.2.62

- feat(docs): Word table layout tools (split, autofit, sizes, alignment, direction, margins, repeat header rows, select, gridlines)
- feat(docs): picture tools (remove background, transparency, artistic effects, compress, reset) and shadow, reflection, bevel, 3D picture styles
- feat(docs): Home ribbon multilevel lists, paragraph borders, underline styles, text effects and Select menu with selection pane
- feat(teams): add team data model, store and Firestore rules with role ladder
- feat: add Linux desktop packages and downloads
- feat(docs): online pictures from Wikimedia Commons with license credit, and bilingual parallel translation table
- i18n(docs): English strings for mailings, table, picture, home and online pictures tools
- Merge remote-tracking branch 'origin/main' into claude/continue-2745af
- feat: show all desktop platforms with official logos
- feat(sheet): Excel ribbon parity for Formulas, Page Layout, Insert, Data, Review, View, Automate and Draw
- Merge branch 'claude/xem-sheet-interface-features-82e716' into claude/continue-2745af
- i18n(sheet): English step labels
- fix: preserve Linux launcher line endings in release archives

## 0.2.61

- Keep open tabs when the desktop app restarts or updates, instead of reopening only the last document.
- Load a restored tab only when it is first opened, so startup no longer boots every document at once.
- Hide the Home sidebar scrollbar while a document tab is shown; on macOS it was drawn over the document.
- Store each queued cloud change in its own outbox entry, so a large pending upload (such as a big PDF) no longer slows every save and makes new tabs load for a long time.

## 0.2.60

- Open any number of documents at once in tabs above the workspace (Word, Excel, PowerPoint, PDF and images together). Each tab keeps its own editor alive, so switching is instant and undo history, selection and scroll position survive.
- Switch tabs from the keyboard on the web and in the desktop app (Alt on Windows/Linux, Control on macOS): Alt+] / Alt+[ next and previous tab, Alt+1 Home, Alt+2-8 that tab, Alt+9 the last tab, Alt+W close, Alt+Shift+T reopen the last closed tab, Alt+T back to Home to open or create a file. Ctrl+Tab / Ctrl+Shift+Tab and Ctrl+W also work in the desktop app, where no browser claims them. Tab tooltips show each shortcut.
- Restore open tabs after reloading; closing a tab saves it first and keeps it open if saving fails.
- Defer cloud updates for every file open in any tab, so a change from another device creates a conflict copy instead of overwriting an open document.
- Print from a document tab in the desktop app through the main window, so every page prints.
- Allow the app to frame itself (same origin only); other sites stay blocked.

## 0.2.59

- feat: rebuild Settings with Office-style options for Docs, Sheets and Slides

## 0.2.58

- feat: split Word documents by printed page ranges
- fix: preserve spacing at automatic Word page starts
- test: cover automatic page starts in Word layouts

## 0.2.57

- feat(sheets): run VBA events and UserForms from .xlsm files

## 0.2.56

- feat: merge and split native PDF and Office files
- feat(slides): read and write real pptx, add shapes, multi-select and grouping

## 0.2.55

- feat: add an English interface for the whole app

## 0.2.54

- feat(slides): play every animation and transition for real
- feat(sheets): run VBA from .xlsm files and export macros to Excel

## 0.2.53

- feat(sheets): add Excel keyboard shortcuts and EUROCONVERT
- feat(sheets): add PIVOTBY and WEBSERVICE, trim DOLLAR output
- feat(sheets): add row and column grouping and manual page breaks
- feat(sheets): add macro recording, a macro manager and sheet buttons

## 0.2.52

- feat(auth): hand the desktop sign-in over an encrypted Firestore relay
- fix(rules): drop the desktopLogins TTL policy, which needs billing

## 0.2.51

- fix(release): call Windows OpenSSH explicitly on Windows

## 0.2.50

- fix: keep desktop sign-in callback reachable and drop the token on page restore

## 0.2.49

- feat: center desktop sign-in card and return to the app automatically

## 0.2.48

- perf: open files faster by loading the editor in parallel with the file

## 0.2.47

- perf: load heavy libraries on demand and move xlsx work off the main thread

## 0.2.46

- fix(sheets): clear the whole selection when Backspace is pressed on a range

## 0.2.45

- fix(slides): scale the slideshow to fill and center on any screen

## 0.2.44

- fix(conversion): editable PDF/image to PowerPoint and Word without tables to Excel

## 0.2.43

- feat(conversion): move format conversion to the sidebar with a pair picker
- feat(conversion): open a compact pair menu from the sidebar
- feat(conversion): CSV to Excel builds a real table, add PNG/JPG pairs
- feat(conversion): draw cell borders and padding in CSV to Excel tables
- feat(conversion): app-style logos for CSV, PNG, JPG and other formats

## 0.2.42

- fix(sheets): default imported fonts to Arial and normalize Vietnamese text

## 0.2.41

- feat: add batch document conversion with local bilingual OCR
- fix: preserve bundled OCR runtime line endings

## 0.2.40

- Wait for a successful document save before closing the desktop window or quitting the app; retain the document when saving fails, and preserve deferred macOS termination requests.
- Commit pending spreadsheet cell and formula-bar edits before exit, including text entered without pressing Enter.
- Prevent exit during document processing and prevent editing or queued file imports during update installation.
- Preserve image filters, transformations and comments when reopening files or restoring snapshots.
- Include version history in workspace backups, validate complete imports before writes, and retain compatibility with older backups.
- Update local version history atomically so concurrent saves or deletes cannot overwrite each other.
- Continue opening queued desktop files after an unreadable file, failed import or canceled password prompt.
- Advertise PowerPoint document associations in the macOS app.
