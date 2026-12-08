# Change constraints

- Keep the app usable by opening `index.html` directly in desktop Chromium. Do not introduce JavaScript modules, a build step, or external dependencies; Chromium restricts module loading from `file://`.
- Preserve compatibility with existing `project.json` files. Validate project data, report invalid input clearly, and keep the current project intact when opening fails.
- A failed save must not clear the unsaved-changes indicator. If cleanup fails after a successful save, keep the saved project intact and report the cleanup error.
- Unexpeted failues must land in console log with stack trace.
- Save as must copy every referenced image. Remove only unreferenced app-generated images; leave unrelated files and subfolders untouched.
- Preserve the print layout: each month is one portrait A4 page, with photos in the upper two thirds and a seven-column calendar in the lower third. Screen zoom must not change saved photo coordinates or print layout.
- Run the model tests with `node --test test/model.test.js`.
