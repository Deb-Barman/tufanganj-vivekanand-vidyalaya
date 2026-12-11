"""Type-ahead data for the import sheet: right lists per import, Super Admin only."""
from accounts.models import Role, User

from .tests import PW, Base


class SuggestTests(Base):
    def get(self, key):
        return self.client.get(f"/api/imports/{key}/suggest/")

    def test_only_what_the_import_needs(self):
        User.objects.create_user("aarav.sen", PW, role=Role.STUDENT, full_name="Aarav Sen")
        res = self.get("results")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res["Cache-Control"], "no-store")
        data = res.json()
        self.assertEqual(data["subjects"], [{"name": "Physics", "class": "Class XI", "stream": "Science", "session": "2026-2027"}])
        self.assertEqual(data["students"][0]["u"], "aarav.sen")
        self.assertNotIn("usernames", data)

        subjects = self.get("subjects").json()
        self.assertNotIn("students", subjects)
        self.assertNotIn("teachers", subjects)
        self.assertIn("aarav.sen", self.get("students").json()["usernames"])

    def test_every_import_answers_and_unknown_is_404(self):
        for item in self.client.get("/api/imports/").json()["imports"]:
            self.assertEqual(self.get(item["key"]).status_code, 200, item["key"])
        self.assertEqual(self.get("nope").status_code, 404)

    def test_others_cannot_read_it(self):
        self.client.force_authenticate(User.objects.create_user("t1", PW, role=Role.TEACHER, full_name="T"))
        self.assertEqual(self.get("students").status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.get("students").status_code, 401)
