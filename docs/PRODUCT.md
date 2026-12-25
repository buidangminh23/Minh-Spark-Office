# Product principles: Office 23

Read this before working in this repository. Details are in `README.md` and `CHANGELOG.md`.

## Who it is for and the job it does

- A free office suite for Vietnamese users: 23 Docs, 23 Sheets, 23 Slides, 23 PDF, 23 Photos and the 23 AI assistant (README).
- It runs on the web and as desktop apps for Windows, macOS and Linux, plus an Android app (README, CHANGELOG).
- Vietnamese number and date formats are supported, with an English interface (README).

## Main flows

- Create, open, edit and export documents, spreadsheets, presentations and PDFs (README).
- Convert and OCR files on the device (README).
- Work as a guest with local drafts, or sign in with Google to sync files across web and apps.
- Share with invited members who have a role: owner, admin, editor or viewer (firestore.rules).
- Ask the AI assistant, within the free daily quota stated in the README (README).
- Practise MOS exercises and start from templates (README).

## Product invariants

- "Office 23" is the product name. "Minh Spark" remains the publisher. The repository name, domain, installer file names, bundle identifier and ProgIDs keep their old names on purpose so installed data and updates keep working. The Linux product name also stays unchanged.
- Saving or exporting a `.docx`, `.xlsx` or `.pptx` keeps the parts of the original file, so it still opens in Microsoft Office with its format and features. An unchanged file returns the exact original bytes.
- No document content is sent to a conversion or OCR service (README).
- Lossy conversions are described honestly; the interface states the limits instead of claiming lossless conversion (README).
- History and file content are never silently truncated when a limit is reached (README).
- Guest drafts stay on the device and are never assigned to an account without the user acting (README).
- Macros are enabled when a file is opened. There is no "enable macros" bar, and the default is not changed back to asking.
- In Sheets, confirming a cell with Tab or Enter widens the column to fit the content.
- Every web change ships with a new desktop app version in the same round.
- Auto-update is on by default and is not turned off without the owner's consent.
- Installed apps never show a "Download app" button; only the browser does.
- Template IDs and MOS IDs stay stable. A new grading rule needs an app release (README).

## Deliberately not done

- No Gmail or Drive permissions: Google sign-in asks for standard identity scopes only (README).
- No claim of lossless conversion between formats (README).
- The macOS app is not Developer ID signed or notarized, so the DMG is never the primary install path.
- Open With entries are registered without replacing the user's existing default apps (README).
- The first native home version on the feature branch leaves out native editors, settings, teams, MOS, conversion, Android and iOS (docs/native-home/contract.md, present on the feature branch).

## Release scope

- A release covers Windows, macOS and Linux at the same version.
- Installers of the previous three versions are kept.
- New UI is screenshotted and approved by the owner before release or deploy.
- Before launch, go through the checklist and report each item as pass, not applicable or missing.
