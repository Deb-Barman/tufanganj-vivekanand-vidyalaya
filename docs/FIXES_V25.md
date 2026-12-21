# V25 — Private contact details, class Ranking, and teachers can publish

## 1. Profiles: new look + private contact details
**My profile** now has a hero card (photo, role, class/department, two progress rings) and four tabs:
**Overview · Contact & details · Public page · Skills & work** (the Super Admin sees Overview and Contact only — no public page).
Tabs are linkable: `/dashboard/profile?tab=contact`.

**Contact & details (private)** — new, every role can fill it in:
- up to **5 phone numbers** (Mobile / WhatsApp / Home / Work / Other, "on WhatsApp" tick, one **Main**)
- up to **5 e-mail addresses** (Personal / School / Parent / Other, one **Main**)
- up to **6 family & emergency contacts** (name, relation, phone, emergency tick)
- address, town, district, state, PIN, date of birth, blood group, best time to reach, preferred way (call / WhatsApp / e-mail)
- Numbers are cleaned on the server: `98765 43210`, `09876543210`, `+91 98765-43210` all become `+919876543210`; duplicates, wrong lengths, bad e-mails and bad PINs are refused with a clear message.
- Not collected on purpose: Aadhaar / ID numbers, religion / caste, health conditions.

**Who can see it (enforced by the server, not the browser)**
| | read | edit |
|---|---|---|
| the person | own | own |
| Teacher | any student or teacher | — |
| Super Admin | any student or teacher | any (to fix a wrong number) |
| other students / visitors | never | never |

It lives in its own table (`private_details`), is never part of a public profile, and every response is `Cache-Control: no-store`.
The Super Admin's own details are not listed for anyone else. The main phone/e-mail stays in step with the old `phone`/`email` fields (Accounts page, bulk import); the Super Admin's e-mail is never changed from here because it is their login.

**Contacts page (new, Teacher + Super Admin)** — sidebar → People → *Contacts*: search, filter by class, one-tap **Call / WhatsApp / E-mail**, full detail pop-up, "Copy numbers", and a count of who has no phone or e-mail yet. The Super Admin can edit anyone's details there.

## 2. Ranking (new page for everyone)
Sidebar → Academics → **Ranking** (students also get a "My rank" button on their home page).
- **Student:** "You are 3rd in your class, out of 42" — for **every exam** (SEM 1 … Annual) and for **all exams together**; rank history across exams; class average; top-of-the-class list. Earlier class years are readable too.
- **Teacher / Super Admin:** whole class table with percentage, marks, and who is **not ranked yet and which subject is missing**; filter; **Download CSV**.
- **Rules:** ranked by percentage; equal percentages share a rank (1, 2, 2, 4); a student is ranked only when marks are in for every subject of that exam, so a half-filled marks sheet never puts anyone first. "All exams together" adds every exam that already has a ranking.
- **Privacy controls (Super Admin, on the Ranking page):** switch the page off for students while marks are still being entered, and choose how many top students students may see (0 = students see only their own rank). Teachers and the Super Admin always see everything.
- A student can never open the ranking of a class they were not in.

## 3. Teachers can publish Notices, Blog articles and Articles
- A **Teacher** can now create notices and blog articles (published immediately, or saved as a draft for articles) — like the Super Admin.
- A Teacher can **edit, unpublish and delete only their own** posts. The Super Admin can change or remove anything. Students can read only.
- A teacher's **draft** is visible only to that teacher and the Super Admin (also not by guessing the ID).
- The public Notices and Blog pages show **"Posted by <teacher>"** for teacher posts. "My notices" / "My articles" filters added.
- Blog and Article are the same thing in this site (one "Blog & Articles" list).

## API (additive)
- `GET/PATCH /api/auth/me/contact/`
- `GET /api/auth/contacts/` (`?role= &school_class= &search= &page=`) and `GET/PATCH /api/auth/contacts/<id>/` (PATCH = Super Admin only)
- `GET /api/academics/ranking/?school_class=<id>&term=ALL|SEM1|SEM2|SEM3|SEM4|ANNUAL`
- `AcademicSession` gains `ranking_visible` (default on) and `ranking_top` (default 10, 0–50)
- Notices and articles gain `created_by_name` / `created_by_role`

## Deploy
1. Upload the files in the zip to GitHub, keeping the folder paths. **No files to delete.**
2. Render runs the two new migrations automatically on deploy (`accounts 0009_private_details`, `academics 0016_ranking_settings`). They only add a table and two columns — nothing existing is changed.
3. Tests: 379 backend tests pass (`python manage.py test`), frontend `tsc`, lint and build are clean.
