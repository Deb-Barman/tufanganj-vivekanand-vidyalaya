# V23 — Excel-style Bulk import sheet with smart suggestions

## Suggestions while typing
- **From school records:** classes, streams, sessions, subjects (filtered by the row's class and stream), student and teacher usernames (searching a person's name also works), departments, rooms, labels, event titles, exam names.
- **Built in:** terms, days, periods, P/A, full marks, dates ("Today"), times, common subject names.
- **Smart:** `11` finds Class XI, new usernames are made from the full name, next roll number, next period.
- **Never suggested:** password, full name, phone, email, guardian details, marks.
- A wavy amber underline marks a value that matches nothing in the school records.
- Enter or Tab accepts the highlighted suggestion. Esc keeps exactly what you typed.

## Excel-style tools
Undo / redo, cell / row / column selection, copy / cut / paste (also to and from Excel and Google Sheets),
drag-to-fill with series, fill down / right, insert / duplicate / delete rows, sort, find and replace,
fix spelling, make usernames, remove repeated rows, change case, count / sum / average, formula bar,
full screen, CSV download.

**Phone:** tap **Select**, tap the first cell, then the last cell. Drag the small square to auto fill.

**Keyboard:** Ctrl+Z / Y, Ctrl+C / X / V, Ctrl+D / R, Ctrl+F, Ctrl+A, Shift+arrows, Alt+Down (open suggestions).

**Not included:** formulas (`=SUM`), cell colours or merging, multiple tabs, column filters.

## Deploy
1. Upload the files in the zip to GitHub, keeping the folder paths. No files to delete.
2. Let **Render** redeploy (new API: `GET /api/imports/<kind>/suggest/`, Super Admin only) and **Vercel** redeploy.
3. No database migration and no new packages.

## Check
- `cd backend && python manage.py test bulkimport`
- `cd frontend && node --experimental-strip-types scripts/sheet-check.mjs && npm run build`
