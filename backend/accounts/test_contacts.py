"""V25 — private contact details: many phones / e-mails, visible only to the owner, Teachers and the Super Admin."""
from academics.models import AcademicSession, SchoolClass, StudentProfile
from config.testing import BaseAPITestCase

from .contacts import normalize_phone
from .models import PrivateDetails, PublicProfile, Role, User


class PhoneRules(BaseAPITestCase):
    def test_everyday_ways_of_typing_a_number(self):
        for typed, clean in [
            ("98765 43210", "+919876543210"), ("09876543210", "+919876543210"), ("+91 98765-43210", "+919876543210"),
            ("919876543210", "+919876543210"), ("0091 98765 43210", "+919876543210"), ("+971 50 123 4567", "+971501234567"),
            ("03582 262626", "+913582262626"),  # an STD landline
        ]:
            self.assertEqual(normalize_phone(typed), clean, typed)

    def test_bad_numbers_are_refused_with_a_hint(self):
        for typed in ["", "abc", "12345", "5876543210", "+91 12345 67890", "98765x43210", "+1234"]:
            with self.assertRaises(ValueError, msg=typed):
                normalize_phone(typed)


class ContactBase(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        session = AcademicSession.objects.create(label="2026-2027", is_current=True)
        self.klass = SchoolClass.objects.create(name="Class XI", stream="Science", session=session)
        self.admin = self.make_admin()
        self.teacher = self.make_user("mr.sen", Role.TEACHER, full_name="Mr Sen", phone="9333333333")
        self.other_teacher = self.make_user("mrs.das", Role.TEACHER, full_name="Mrs Das")
        self.asha = self.make_user("asha", Role.STUDENT, full_name="Asha Roy", phone="9111111111", email="asha@example.com")
        self.ravi = self.make_user("ravi", Role.STUDENT, full_name="Ravi Paul")
        StudentProfile.objects.filter(user=self.asha).update(school_class=self.klass, roll_number="7", guardian_name="Mr Roy", guardian_contact="9222222222")
        StudentProfile.objects.filter(user=self.ravi).update(school_class=self.klass, roll_number="8")
        self.admin_c, self.teacher_c = self.login(self.admin), self.login(self.teacher)
        self.asha_c, self.ravi_c = self.login(self.asha), self.login(self.ravi)

    def save_mine(self, client, **body):
        return client.patch("/api/auth/me/contact/", body, format="json")


class OwnerEditing(ContactBase):
    def test_the_number_the_office_already_has_is_shown_first(self):
        data = self.asha_c.get("/api/auth/me/contact/").data
        self.assertEqual([p["number"] for p in data["phones"]], ["+919111111111"])
        self.assertEqual([e["email"] for e in data["emails"]], ["asha@example.com"])
        self.assertEqual(data["school_record"]["guardian_contact"], "9222222222")

    def test_many_phones_and_emails_with_one_primary_each(self):
        res = self.save_mine(self.asha_c, phones=[
            {"label": "Mobile", "number": "98765 43210"},
            {"label": "WhatsApp", "number": "+91 91234 56789", "primary": True},
            {"label": "Home", "number": "03582 262626"},
            {"number": ""},  # an empty row from the form is ignored
        ], emails=[{"label": "Personal", "email": "Asha.Roy@Example.com"}, {"label": "School", "email": "asha@school.test", "primary": True}])
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual([p["number"] for p in res.data["phones"]], ["+919876543210", "+919123456789", "+913582262626"])
        self.assertEqual([p["primary"] for p in res.data["phones"]], [False, True, False])
        self.assertTrue(res.data["phones"][1]["whatsapp"])
        self.assertEqual([e["email"] for e in res.data["emails"]], ["asha.roy@example.com", "asha@school.test"])
        self.assertEqual([e["primary"] for e in res.data["emails"]], [False, True])
        # older screens keep working: User.phone / User.email follow the primary entries
        self.asha.refresh_from_db()
        self.assertEqual((self.asha.phone, self.asha.email), ("+919123456789", "asha@school.test"))

    def test_first_entry_becomes_primary_when_none_is_marked(self):
        res = self.save_mine(self.asha_c, phones=[{"number": "9876543210"}, {"number": "9123456789"}])
        self.assertEqual([p["primary"] for p in res.data["phones"]], [True, False])

    def test_limits_and_duplicates_and_bad_values(self):
        cases = [
            {"phones": [{"number": f"98765432{i:02d}"} for i in range(6)]},
            {"phones": [{"number": "9876543210"}, {"number": "+91 98765 43210"}]},
            {"phones": [{"number": "12345"}]},
            {"emails": [{"email": "not-an-email"}]},
            {"emails": [{"email": "a@b.co"}, {"email": "A@B.CO"}]},
            {"people": [{"name": "Dad", "phone": "123"}]},
            {"people": [{"name": "", "phone": "9876543210"}]},
            {"pincode": "12345"}, {"blood_group": "Z+"}, {"date_of_birth": "2030-01-01"}, {"preferred_contact": "pigeon"},
        ]
        for body in cases:
            self.assertEqual(self.save_mine(self.asha_c, **body).status_code, 400, body)

    def test_changing_only_the_address_keeps_the_office_phone(self):
        res = self.save_mine(self.asha_c, address_line="Ward 3, Station Road", town="Tufanganj", district="Cooch Behar", state="West Bengal", pincode="736159", blood_group="b+", best_time="after 5 pm")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data["town"], res.data["pincode"], res.data["blood_group"]), ("Tufanganj", "736159", "B+"))
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.phone, "9111111111")  # not wiped by an unrelated edit
        self.assertEqual([p["number"] for p in self.asha_c.get("/api/auth/me/contact/").data["phones"]], ["+919111111111"])

    def test_family_and_emergency_contacts(self):
        res = self.save_mine(self.asha_c, people=[{"name": "Mr Roy", "relation": "Father", "phone": "92222 22222", "emergency": True}, {"name": "Mrs Roy", "relation": "Mother", "phone": "+91 93333 33333"}])
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual([(p["name"], p["phone"], p["emergency"]) for p in res.data["people"]], [("Mr Roy", "+919222222222", True), ("Mrs Roy", "+919333333333", False)])

    def test_html_is_stripped_from_text_fields(self):
        res = self.save_mine(self.asha_c, address_line="<script>alert(1)</script>Ward 3")
        self.assertNotIn("<script", res.data["address_line"])

    def test_the_super_admin_login_email_is_never_changed_from_here(self):
        res = self.save_mine(self.admin_c, emails=[{"email": "other@school.test"}], phones=[{"number": "9000000000"}])
        self.assertEqual(res.status_code, 200, res.data)
        self.admin.refresh_from_db()
        self.assertEqual(self.admin.email, "head@school.test")
        self.assertEqual(self.admin.phone, "+919000000000")

    def test_must_be_signed_in(self):
        self.client.credentials()
        self.assertEqual(self.client.get("/api/auth/me/contact/").status_code, 401)


class WhoCanSee(ContactBase):
    def setUp(self):
        super().setUp()
        self.save_mine(self.asha_c, phones=[{"number": "9876543210"}, {"number": "9123456789"}], address_line="Ward 3", people=[{"name": "Mr Roy", "relation": "Father", "phone": "9222222222", "emergency": True}])

    def test_students_cannot_see_anyone_elses_details(self):
        self.assertEqual(self.ravi_c.get("/api/auth/contacts/").status_code, 403)
        self.assertEqual(self.ravi_c.get(f"/api/auth/contacts/{self.asha.pk}/").status_code, 403)
        self.assertEqual(self.ravi_c.patch(f"/api/auth/contacts/{self.asha.pk}/", {"town": "x"}, format="json").status_code, 403)

    def test_a_teacher_and_the_super_admin_can_read_a_student(self):
        for c in (self.teacher_c, self.admin_c):
            res = c.get(f"/api/auth/contacts/{self.asha.pk}/")
            self.assertEqual(res.status_code, 200)
            self.assertEqual([p["number"] for p in res.data["phones"]], ["+919876543210", "+919123456789"])
            self.assertEqual(res.data["address_line"], "Ward 3")
            self.assertEqual(res.data["school_record"]["class_label"], "Class XI Science")
            self.assertEqual(res.data["school_record"]["roll_number"], "7")
            self.assertIn("no-store", res.headers["Cache-Control"])

    def test_a_teacher_can_read_but_not_edit(self):
        self.assertEqual(self.teacher_c.get(f"/api/auth/contacts/{self.ravi.pk}/").status_code, 200)
        self.assertEqual(self.teacher_c.patch(f"/api/auth/contacts/{self.asha.pk}/", {"town": "x"}, format="json").status_code, 403)

    def test_only_the_super_admin_can_correct_someone_elses(self):
        res = self.admin_c.patch(f"/api/auth/contacts/{self.asha.pk}/", {"phones": [{"number": "9000000001"}]}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["phones"][0]["number"], "+919000000001")
        self.assertTrue(res.data["updated_by_office"])
        self.asha.refresh_from_db()
        self.assertEqual(self.asha.phone, "+919000000001")

    def test_the_super_admins_own_details_are_not_in_the_directory(self):
        self.assertEqual(self.teacher_c.get(f"/api/auth/contacts/{self.admin.pk}/").status_code, 404)
        names = [r["username"] for r in self.teacher_c.get("/api/auth/contacts/?page_size=200").data["results"]]
        self.assertNotIn(self.admin.username, names)
        self.assertEqual({"asha", "ravi", "mr.sen", "mrs.das"}, set(names))

    def test_directory_filters_and_counts_missing_contacts(self):
        res = self.teacher_c.get(f"/api/auth/contacts/?role=student&school_class={self.klass.id}")
        self.assertEqual([r["username"] for r in res.data["results"]], ["asha", "ravi"])
        self.assertEqual(res.data["summary"], {"no_phone": 1, "no_email": 1})  # Ravi has neither
        self.assertEqual([r["username"] for r in self.teacher_c.get("/api/auth/contacts/?search=roll-or-name&role=student").data["results"]], [])
        self.assertEqual([r["username"] for r in self.teacher_c.get("/api/auth/contacts/?search=ravi").data["results"]], ["ravi"])
        self.assertEqual([r["username"] for r in self.teacher_c.get("/api/auth/contacts/?role=teacher").data["results"]], ["mr.sen", "mrs.das"])

    def test_never_part_of_any_public_page(self):
        PublicProfile.objects.update_or_create(user=self.asha, defaults={"is_public": True, "headline": "Hi"})
        body = self.client.get(f"/api/auth/profiles/student/{self.asha.username}/").content.decode()
        for secret in ("9876543210", "9123456789", "Ward 3", "Mr Roy", "asha@example.com", "9222222222"):
            self.assertNotIn(secret, body)

    def test_deleting_the_account_deletes_the_details(self):
        self.assertTrue(PrivateDetails.objects.filter(user=self.asha).exists())
        self.asha.delete()
        self.assertFalse(PrivateDetails.objects.filter(user_id=self.asha.pk).exists())


class OfficeEditsStayInSync(ContactBase):
    def test_a_phone_typed_in_accounts_becomes_the_primary_one(self):
        self.save_mine(self.asha_c, phones=[{"number": "9876543210", "primary": True}, {"number": "9123456789"}])
        res = self.admin_c.patch(f"/api/auth/admin/users/{self.asha.pk}/", {"phone": "9000000009", "email": "new@school.test"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        data = self.asha_c.get("/api/auth/me/contact/").data
        self.assertEqual(next(p["number"] for p in data["phones"] if p["primary"]), "+919000000009")
        self.assertEqual(next(e["email"] for e in data["emails"] if e["primary"]), "new@school.test")
        self.assertEqual(len(data["phones"]), 2)  # replaced the primary, did not pile up
