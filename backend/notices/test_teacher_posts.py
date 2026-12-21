"""V25 — Teachers publish notices and blog articles like the Super Admin, but change only their own posts."""
from accounts.models import Role
from config.testing import BaseAPITestCase


class TeacherPosts(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.make_admin()
        self.t1 = self.make_user("mr.sen", Role.TEACHER, full_name="Mr Sen")
        self.t2 = self.make_user("mrs.das", Role.TEACHER, full_name="Mrs Das")
        self.stu = self.make_user("asha", Role.STUDENT, full_name="Asha Roy")
        self.a, self.c1, self.c2, self.s = self.login(self.admin), self.login(self.t1), self.login(self.t2), self.login(self.stu)

    # ── notices ──
    def test_a_teacher_publishes_a_notice_that_shows_on_the_public_site(self):
        res = self.c1.post("/api/notices/", {"title": "Class XI test <b>Monday</b>", "body": "Chapters 1-3", "target_class": "Class XI"}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual((res.data["created_by_name"], res.data["created_by_role"], res.data["title"]), ("Mr Sen", "TEACHER", "Class XI test Monday"))
        pub = self.client.get("/api/notices/public/").data["results"][0]
        self.assertEqual((pub["title"], pub["created_by_name"], pub["created_by_role"]), ("Class XI test Monday", "Mr Sen", "TEACHER"))
        self.assertNotIn("created_by", pub)

    def test_students_cannot_publish_or_edit_notices(self):
        self.assertEqual(self.s.post("/api/notices/", {"title": "x", "body": "y"}, format="json").status_code, 403)
        n = self.a.post("/api/notices/", {"title": "Holiday", "body": "Closed"}, format="json").data
        self.assertEqual(self.s.get("/api/notices/").status_code, 200)
        self.assertEqual(self.s.patch(f"/api/notices/{n['id']}/", {"title": "hacked"}, format="json").status_code, 403)
        self.assertEqual(self.s.delete(f"/api/notices/{n['id']}/").status_code, 403)

    def test_a_teacher_changes_only_their_own_notices(self):
        mine = self.c1.post("/api/notices/", {"title": "Mine", "body": "b"}, format="json").data
        office = self.a.post("/api/notices/", {"title": "Office", "body": "b"}, format="json").data
        self.assertEqual(self.c1.patch(f"/api/notices/{mine['id']}/", {"title": "Mine v2"}, format="json").status_code, 200)
        self.assertEqual(self.c2.patch(f"/api/notices/{mine['id']}/", {"title": "stolen"}, format="json").status_code, 403)
        self.assertEqual(self.c2.delete(f"/api/notices/{mine['id']}/").status_code, 403)
        self.assertEqual(self.c1.patch(f"/api/notices/{office['id']}/", {"title": "stolen"}, format="json").status_code, 403)
        self.assertEqual(self.c1.delete(f"/api/notices/{office['id']}/").status_code, 403)
        # the Super Admin can fix or remove anything; the author stays the same
        res = self.a.patch(f"/api/notices/{mine['id']}/", {"title": "Mine v3"}, format="json")
        self.assertEqual((res.status_code, res.data["created_by_name"]), (200, "Mr Sen"))
        self.assertEqual(self.a.delete(f"/api/notices/{mine['id']}/").status_code, 204)
        self.assertEqual(self.c1.delete(f"/api/notices/{mine['id']}/").status_code, 404)

    def test_a_teacher_cannot_claim_a_notice_by_sending_created_by(self):
        office = self.a.post("/api/notices/", {"title": "Office", "body": "b"}, format="json").data
        res = self.c1.post("/api/notices/", {"title": "T", "body": "b", "created_by": office["created_by"]}, format="json")
        self.assertEqual(str(res.data["created_by"]), str(self.t1.pk))

    # ── articles ──
    def article(self, client, **extra):
        body = {"title": "My day at the science fair", "body": "It was great.", "excerpt": "Fair", **extra}
        return client.post("/api/content/articles/", body, format="json")

    def test_a_teacher_writes_and_publishes_an_article(self):
        res = self.article(self.c1, published=False)
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual((res.data["created_by_name"], res.data["created_by_role"], res.data["published"]), ("Mr Sen", "TEACHER", False))
        self.assertEqual(self.client.get("/api/content/articles/public/").data["results"], [])
        self.assertEqual(self.c1.patch(f"/api/content/articles/{res.data['id']}/", {"published": True}, format="json").status_code, 200)
        pub = self.client.get(f"/api/content/articles/public/{res.data['slug']}/").data
        self.assertEqual((pub["created_by_name"], pub["created_by_role"]), ("Mr Sen", "TEACHER"))
        self.assertNotIn("created_by", pub)

    def test_drafts_are_private_to_their_author_and_the_super_admin(self):
        draft = self.article(self.c1, published=False).data
        url = f"/api/content/articles/{draft['id']}/"
        self.assertEqual(self.c1.get(url).status_code, 200)
        self.assertEqual(self.a.get(url).status_code, 200)
        self.assertEqual(self.c2.get(url).status_code, 404)  # another teacher cannot read it by guessing the id
        self.assertEqual(self.s.get(url).status_code, 404)
        self.assertEqual([x["id"] for x in self.c2.get("/api/content/articles/").data["results"]], [])
        self.assertEqual([x["id"] for x in self.c1.get("/api/content/articles/").data["results"]], [draft["id"]])

    def test_a_teacher_changes_only_their_own_articles(self):
        mine = self.article(self.c1, published=True).data
        office = self.article(self.a, published=True, title="Office news").data
        url = lambda x: f"/api/content/articles/{x['id']}/"  # noqa: E731
        self.assertEqual(self.c1.patch(url(mine), {"excerpt": "edited"}, format="json").status_code, 200)
        self.assertEqual(self.c2.patch(url(mine), {"excerpt": "no"}, format="json").status_code, 403)
        self.assertEqual(self.c1.patch(url(office), {"excerpt": "no"}, format="json").status_code, 403)
        self.assertEqual(self.c1.delete(url(office)).status_code, 403)
        self.assertEqual(self.a.patch(url(mine), {"published": False}, format="json").status_code, 200)  # the office can unpublish
        self.assertEqual(self.c1.delete(url(mine)).status_code, 204)

    def test_students_can_read_published_articles_but_never_write(self):
        pub = self.article(self.c1, published=True).data
        self.assertEqual([x["id"] for x in self.s.get("/api/content/articles/").data["results"]], [pub["id"]])
        self.assertEqual(self.article(self.s).status_code, 403)
        self.assertEqual(self.s.patch(f"/api/content/articles/{pub['id']}/", {"title": "x"}, format="json").status_code, 403)
