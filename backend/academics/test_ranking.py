"""V25 — class ranking: fair percentages, shared ranks for ties, nobody ranked on half-filled marks, privacy per role."""
from decimal import Decimal

from accounts.models import Role
from config.testing import BaseAPITestCase

from .models import AcademicSession, ClassEnrollment, Result, SchoolClass, StudentProfile, Subject
from .ranking import ClassRanking


class RankBase(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.session = AcademicSession.objects.create(label="2026-2027", is_current=True)
        self.klass = SchoolClass.objects.create(name="Class XI", stream="Science", session=self.session)
        self.other_klass = SchoolClass.objects.create(name="Class XI", stream="Arts", session=self.session)
        self.maths = Subject.objects.create(name="Maths", school_class=self.klass)
        self.phys = Subject.objects.create(name="Physics", school_class=self.klass)
        self.admin = self.make_admin()
        self.teacher = self.make_user("mr.sen", Role.TEACHER, full_name="Mr Sen")
        self.users = {}
        for i, name in enumerate(["amit", "bina", "chhaya", "dev", "esha"], 1):
            u = self.make_user(name, Role.STUDENT, full_name=name.title())
            StudentProfile.objects.filter(user=u).update(school_class=self.klass, roll_number=str(i))
            self.users[name] = u
        self.t_c, self.a_c = self.login(self.teacher), self.login(self.admin)
        self.c = {n: self.login(u) for n, u in self.users.items()}

    def marks(self, name, term, maths=None, phys=None, full=100):
        p = StudentProfile.objects.get(user=self.users[name])
        for subj, got in ((self.maths, maths), (self.phys, phys)):
            if got is not None:
                Result.objects.update_or_create(student=p, subject=subj, session=self.session, term=term, defaults={"marks_obtained": got, "full_marks": full})

    def get(self, client, **q):
        qs = "&".join(f"{k}={v}" for k, v in q.items())
        return client.get(f"/api/academics/ranking/?{qs}")


class RankingMaths(RankBase):
    def test_percentage_order_with_ties_sharing_a_rank(self):
        # 90+80=85%, 90+80=85%, 70+70=70%, 60+95=77.5%, 50+40=45%
        for n, (m, p) in {"amit": (90, 80), "bina": (80, 90), "chhaya": (70, 70), "dev": (60, 95), "esha": (50, 40)}.items():
            self.marks(n, "SEM1", m, p)
        b = ClassRanking(self.klass).block("SEM1")["rows"]
        got = {k: b[str(StudentProfile.objects.get(user=u).pk)]["rank"] for k, u in self.users.items()}
        self.assertEqual(got, {"amit": 1, "bina": 1, "dev": 3, "chhaya": 4, "esha": 5})

    def test_marks_out_of_different_totals_are_compared_by_percentage(self):
        self.marks("amit", "SEM1", 45, 45, full=50)  # 90 %
        self.marks("bina", "SEM1", 85, 85, full=100)  # 85 %
        rk = ClassRanking(self.klass)
        self.assertEqual(rk.me("SEM1", str(StudentProfile.objects.get(user=self.users["amit"]).pk))["rank"], 1)

    def test_a_half_filled_marks_sheet_does_not_rank_anyone_first(self):
        for n in ("amit", "bina", "chhaya"):
            self.marks(n, "SEM1", 60, 60)
        self.marks("dev", "SEM1", 100, None)  # only Maths entered so far
        rk = ClassRanking(self.klass)
        dev = str(StudentProfile.objects.get(user=self.users["dev"]).pk)
        me = rk.me("SEM1", dev)
        self.assertEqual((me["status"], me["missing"]), ("not_ranked", ["Physics"]))
        self.assertEqual(rk.block("SEM1")["ranked"], 3)

    def test_all_exams_together_needs_every_ranked_exam(self):
        for n, (a, b) in {"amit": (90, 90), "bina": (50, 50)}.items():
            self.marks(n, "SEM1", a, b)
        self.marks("amit", "SEM2", 60, 60)
        self.marks("bina", "SEM2", 100, 100)
        self.marks("chhaya", "SEM1", 70, 70)  # chhaya skipped SEM2 entirely
        rk = ClassRanking(self.klass)
        pk = {n: str(StudentProfile.objects.get(user=u).pk) for n, u in self.users.items()}
        self.assertEqual(rk.me("ALL", pk["amit"])["percent"], 75.0)
        self.assertEqual((rk.me("ALL", pk["amit"])["rank"], rk.me("ALL", pk["bina"])["rank"]), (1, 1))  # both 75 %
        self.assertEqual(rk.me("ALL", pk["chhaya"])["status"], "not_ranked")
        self.assertEqual(rk.me("ALL", pk["chhaya"])["missing"], ["Second Semester"])
        self.assertEqual([h["term"] for h in rk.history(pk["amit"])], ["ALL", "SEM1", "SEM2"])

    def test_no_marks_at_all(self):
        rk = ClassRanking(self.klass)
        self.assertEqual(rk.term_options(), [])
        self.assertEqual(rk.me("ALL", "nobody")["status"], "no_results")


class RankingApi(RankBase):
    def setUp(self):
        super().setUp()
        for n, (m, p) in {"amit": (90, 80), "bina": (80, 70), "chhaya": (70, 60), "dev": (60, 50), "esha": (50, 40)}.items():
            self.marks(n, "SEM1", m, p)

    def test_a_student_sees_own_rank_stats_and_the_top_list(self):
        res = self.get(self.c["chhaya"], term="SEM1")
        self.assertEqual(res.status_code, 200, res.data)
        d = res.data
        self.assertEqual((d["view"], d["visible"]), ("student", True))
        self.assertEqual((d["me"]["rank"], d["me"]["of"], d["me"]["percent"]), (3, 5, 65.0))
        self.assertEqual(d["school_class"]["label"], "Class XI Science")
        self.assertEqual([t["term"] for t in d["terms"]], ["ALL", "SEM1"])
        self.assertEqual(d["stats"], {"average": 65.0, "highest": 85.0, "lowest": 45.0})
        self.assertEqual([t["name"] for t in d["top"]], ["Amit", "Bina", "Chhaya", "Dev", "Esha"])
        self.assertEqual([t["is_me"] for t in d["top"]], [False, False, True, False, False])
        self.assertNotIn("rows", d)
        self.assertIn("no-store", res.headers["Cache-Control"])

    def test_the_leaderboard_size_is_set_by_the_super_admin(self):
        self.session.ranking_top = 2
        self.session.save()
        d = self.get(self.c["esha"], term="SEM1").data
        self.assertEqual([t["name"] for t in d["top"]], ["Amit", "Bina"])
        self.assertEqual(d["me"]["rank"], 5)  # their own rank is still shown
        self.session.ranking_top = 0
        self.session.save()
        d = self.get(self.c["esha"], term="SEM1").data
        self.assertEqual((d["top"], d["me"]["rank"]), ([], 5))
        # no other student's name or marks appears anywhere in the payload
        self.assertNotIn("Amit", str(d))

    def test_the_super_admin_can_hide_ranking_from_students_but_not_from_staff(self):
        self.assertEqual(self.a_c.patch(f"/api/academics/sessions/{self.session.pk}/", {"ranking_visible": False}, format="json").status_code, 200)
        d = self.get(self.c["amit"], term="SEM1").data
        self.assertEqual(d["visible"], False)
        self.assertNotIn("me", d)
        self.assertEqual(self.get(self.t_c, school_class=self.klass.id, term="SEM1").status_code, 200)

    def test_only_the_super_admin_changes_the_ranking_settings(self):
        res = self.t_c.patch(f"/api/academics/sessions/{self.session.pk}/", {"ranking_top": 50}, format="json")
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.a_c.patch(f"/api/academics/sessions/{self.session.pk}/", {"ranking_top": 51}, format="json").status_code, 400)

    def test_a_student_cannot_open_a_class_they_were_never_in(self):
        res = self.get(self.c["amit"], school_class=self.other_klass.id)
        self.assertEqual(res.status_code, 403)
        self.assertEqual(self.get(self.c["amit"], school_class="not-a-uuid").status_code, 403)

    def test_earlier_class_years_stay_readable(self):
        old_s = AcademicSession.objects.create(label="2025-2026")
        old = SchoolClass.objects.create(name="Class X", stream="", session=old_s)
        sub = Subject.objects.create(name="English", school_class=old)
        p = StudentProfile.objects.get(user=self.users["amit"])
        ClassEnrollment.objects.create(student=p, school_class=old)
        Result.objects.create(student=p, subject=sub, session=old_s, term="ANNUAL", marks_obtained=Decimal("88"), full_marks=Decimal("100"))
        d = self.get(self.c["amit"], school_class=old.id, term="ALL").data
        self.assertEqual((d["me"]["rank"], d["me"]["percent"], d["school_class"]["label"]), (1, 88.0, "Class X"))

    def test_staff_see_the_whole_class_with_marks(self):
        self.marks("dev", "SEM1", 60, None)  # dev's Physics goes missing
        Result.objects.filter(student__user=self.users["dev"], subject=self.phys).delete()
        d = self.get(self.t_c, school_class=self.klass.id, term="SEM1").data
        self.assertEqual(d["view"], "staff")
        rows = {r["username"]: r for r in d["rows"]}
        self.assertEqual([r["username"] for r in d["rows"]][:4], ["amit", "bina", "chhaya", "esha"])  # ranked first
        self.assertEqual(rows["dev"]["status"], "not_ranked")
        self.assertEqual(rows["dev"]["missing"], ["Physics"])
        self.assertEqual((rows["amit"]["got"], rows["amit"]["full"], rows["amit"]["rank"]), (170.0, 200.0, 1))
        self.assertEqual((d["ranked"], d["examinees"], d["provisional"], d["class_size"]), (4, 5, True, 5))
        self.assertEqual(d["session"]["ranking_top"], 10)

    def test_staff_must_choose_a_class_and_a_real_term(self):
        self.assertIsNone(self.get(self.t_c).data["school_class"])
        self.assertEqual(self.get(self.t_c, school_class=self.klass.id, term="SEM9").status_code, 400)
        self.assertEqual(self.get(self.t_c, school_class="00000000-0000-0000-0000-000000000000").status_code, 400)

    def test_signed_out_is_refused(self):
        self.client.credentials()
        self.assertEqual(self.client.get("/api/academics/ranking/").status_code, 401)
