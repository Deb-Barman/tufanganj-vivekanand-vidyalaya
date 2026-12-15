# V24 — Homework and Projects: 50% when the student ticks, 100% when the teacher approves

## How it works
1. **Student taps the circle** → the item is **50%** (half-filled circle, "waiting for teacher"). The student can still undo it.
2. **Student hands the work in at school.**
3. **The teacher who set it opens "Check & approve"**, matches the ticks with what was really handed in, and taps **Approve** → **100%** ✅.
4. After approval the student can no longer undo it. The teacher can **Undo** (back to 50%) or **Send back** (removes the tick, so the student must tick again).

Teachers can also **Approve all waiting**, and can approve a student who handed work in but forgot to tick.

## Who can do what
- Student: tick and untick (until approved). Cannot approve.
- Teacher: approve only the homework and projects they set. Super Admin: any.
- Approval works after the end date too, because checking happens at school.

## Where the percentages show
- Student: homework page, projects page, dashboard homework card. The bar is the average of all items (0 / 50 / 100).
- Teacher: each item shows "x approved · y ticked of N" and a "Check & approve (n waiting)" button.
- Public profile "homework done" counts **only teacher-approved** homework, so it can be trusted.

## Old data
Every tick made before this upgrade is kept at **100%** by the migration. Nothing needs re-checking.

## API (additive; old fields still work)
- Homework and projects now also return `status` (none | submitted | approved), `progress` (0 / 50 / 100) for students, and `approved` (count) for staff. `done` still means "ticked".
- `POST /api/academics/homework/<id>/review/` and `/projects/<id>/review/` with `{action: approve | unapprove | send_back, students: [ids]}`.
- The completions list rows now include `status`, `progress`, `approved_at`, `approved_by_name`.

## Deploy
1. Upload the files in the zip to GitHub, keeping the folder paths. No files to delete.
2. Render redeploys and runs migration `0015_work_approval` (adds 2 columns, keeps old ticks at 100%). Vercel redeploys.
3. Deploy Render first, or at the same time. The new screen needs the new API.

## Check
`cd backend && python manage.py test academics accounts` and `cd frontend && npm run build`
