"""V23 — a student's tick is 50 %; it becomes 100 % only when the teacher who set the work approves it."""
from datetime import timedelta

from django.utils import timezone

from accounts.models import Role

from .models import HomeworkCompletion, ProjectCompletion
from .test_projects import ProjectBase


class WorkApproval(ProjectBase):
    def setUp(self):
        super().setUp()
        self.pr = self.make()
        res = self.teacher_c.post(
            "/api/academics/homework/",
            {"school_class": str(self.klass.id), "subject": str(self.subject.id), "title": "Read chapter 3", "start_date": str(self.today), "due_date": str(self.today + timedelta(days=3))},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.hw = res.data
        self.items = {"projects": self.pr, "homework": self.hw}

    def tick(self, kind, done=True, client=None):
        return (client or self.stu_c).post(f"/api/academics/{kind}/{self.items[kind]['id']}/done/", {"done": done}, format="json")

    def review(self, kind, action, students=None, client=None):
        body = {"action": action, "students": students if students is not None else [str(self.stu_user.id)]}
        return (client or self.teacher_c).post(f"/api/academics/{kind}/{self.items[kind]['id']}/review/", body, format="json")

    def mine(self, kind):
        return next(r for r in self.stu_c.get(f"/api/academics/{kind}/").data["results"] if r["id"] == self.items[kind]["id"])

    def test_the_full_journey_for_homework_and_projects(self):
        for kind in ("homework", "projects"):
            self.assertEqual((self.mine(kind)["status"], self.mine(kind)["progress"]), ("none", 0))
            res = self.tick(kind)
            self.assertEqual((res.status_code, res.data["status"], res.data["progress"]), (200, "submitted", 50))
            row = self.mine(kind)
            self.assertEqual((row["done"], row["status"], row["progress"]), (True, "submitted", 50))
            # the teacher sees one ticked, none approved
            staff = next(r for r in self.teacher_c.get(f"/api/academics/{kind}/").data["results"] if r["id"] == self.items[kind]["id"])
            self.assertEqual((staff["submitted"], staff["approved"], staff["status"]), (1, 0, None))

            ok = self.review(kind, "approve")
            self.assertEqual(ok.status_code, 200, ok.data)
            self.assertEqual(ok.data["changed"], 1)
            mine = [r for r in ok.data["students"] if r["student"] == str(self.stu_user.id)][0]
            self.assertEqual((mine["status"], mine["progress"], mine["approved_by_name"] != ""), ("approved", 100, True) if self.teacher.full_name else ("approved", 100, False))
            self.assertEqual((self.mine(kind)["status"], self.mine(kind)["progress"]), ("approved", 100))

            # approved is final for the student
            locked = self.tick(kind, done=False)
            self.assertEqual(locked.status_code, 400)
            self.assertEqual(self.mine(kind)["progress"], 100)

    def test_teacher_can_undo_an_approval_and_send_work_back(self):
        self.tick("homework")
        self.review("homework", "approve")
        self.assertEqual(self.review("homework", "unapprove").data["students"][0]["progress"], 50)
        self.assertTrue(HomeworkCompletion.objects.get().approved_at is None)
        # student may now untick it again
        self.assertEqual(self.tick("homework", done=False).status_code, 200)
        self.tick("homework")
        res = self.review("homework", "send_back")
        self.assertEqual((res.data["changed"], res.data["students"][0]["status"]), (1, "none"))
        self.assertEqual(HomeworkCompletion.objects.count(), 0)

    def test_teacher_can_approve_work_the_student_forgot_to_tick(self):
        res = self.review("projects", "approve")
        self.assertEqual((res.status_code, res.data["changed"]), (200, 1))
        self.assertEqual(ProjectCompletion.objects.get().progress, 100)

    def test_approving_twice_changes_nothing_the_second_time(self):
        self.tick("projects")
        self.assertEqual(self.review("projects", "approve").data["changed"], 1)
        self.assertEqual(self.review("projects", "approve").data["changed"], 0)

    def test_who_may_approve(self):
        self.tick("homework")
        self.assertEqual(self.review("homework", "approve", client=self.stu_c).status_code, 403)
        self.assertEqual(self.review("homework", "approve", client=self.other_teacher_c).status_code, 404)  # not their homework
        self.assertEqual(HomeworkCompletion.objects.get().approved_at, None)
        self.assertEqual(self.review("homework", "approve", client=self.admin_c).status_code, 200)
        anon = self.client.post(f"/api/academics/homework/{self.hw['id']}/review/", {}, format="json")
        self.assertIn(anon.status_code, (401, 403))

    def test_bad_requests_are_rejected(self):
        self.assertEqual(self.review("homework", "delete").status_code, 400)
        self.assertEqual(self.review("homework", "approve", students=[]).status_code, 400)
        self.assertEqual(self.review("homework", "approve", students=["nope"]).status_code, 400)
        # a student of ANOTHER class cannot be approved for this item
        self.assertEqual(self.review("homework", "approve", students=[str(self.outsider_user.id)]).status_code, 400)
        self.assertEqual(HomeworkCompletion.objects.count(), 0)

    def test_the_checking_list_shows_every_state(self):
        self.tick("projects")
        rows = self.teacher_c.get(f"/api/academics/projects/{self.pr['id']}/completions/").data["students"]
        self.assertEqual([(r["done"], r["status"], r["progress"]) for r in rows], [(True, "submitted", 50)])

    def test_students_cannot_see_other_students_state_or_counts(self):
        self.tick("homework")
        row = self.mine("homework")
        self.assertIsNone(row["submitted"])
        self.assertIsNone(row["approved"])
