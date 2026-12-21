"""
Custom user model for TVV Portal.

Architecture note: Django owns authentication and authorization end to
end. Supabase is used only as the managed Postgres instance (via
DATABASE_URL) and for Storage (media files) — NOT for Supabase Auth and
NOT for Row Level Security as an access-control layer. Every permission
check in this project happens in Django/DRF (accounts/permissions.py),
because context.md requires "the backend must enforce authentication and
authorization" and "never rely on frontend checks for security" — Django
is that backend.

Security invariants for this model:
- No public registration endpoint exists anywhere in this project.
- Passwords are always hashed via Django's default PBKDF2 hasher.
- A disabled account (is_active_account=False) fails authentication even
  with a valid password — checked in both the login serializer and the
  DRF permission classes, not just one place.
"""
import uuid

from django.conf import settings
from django.contrib.auth.base_user import BaseUserManager
from django.contrib.auth.models import AbstractUser
from django.db import models


class Role(models.TextChoices):
    SUPER_ADMIN = "SUPER_ADMIN", "Super Admin"
    TEACHER = "TEACHER", "Teacher"
    STUDENT = "STUDENT", "Student"


class UserManager(BaseUserManager):
    """
    All user creation goes through create_user/create_superuser. There is
    no self-serve registration path — Teacher/Student accounts are created
    exclusively via accounts.views.AdminUserListCreateView (Super-Admin-only,
    see accounts/permissions.py), and the first Super Admin is created via
    `manage.py createsuperuser` on the server.
    """

    use_in_migrations = True

    def _create_user(self, username, password, **extra_fields):
        if not username:
            raise ValueError("Users must have a username")
        user = self.model(username=username, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, username, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", False)
        extra_fields.setdefault("is_superuser", False)
        return self._create_user(username, password, **extra_fields)

    def create_superuser(self, username, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("role", Role.SUPER_ADMIN)
        if extra_fields.get("is_staff") is not True:
            raise ValueError("Superuser must have is_staff=True")
        if extra_fields.get("is_superuser") is not True:
            raise ValueError("Superuser must have is_superuser=True")
        return self._create_user(username, password, **extra_fields)


class User(AbstractUser):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    role = models.CharField(max_length=20, choices=Role.choices, db_index=True)
    full_name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20, blank=True)
    is_active_account = models.BooleanField(
        default=True,
        help_text="Super Admin can disable an account without deleting it.",
    )
    must_change_password = models.BooleanField(
        default=False,
        help_text="Legacy flag, no longer used: the password the Super Admin sets is the user's real password.",
    )
    failed_login_attempts = models.PositiveSmallIntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = UserManager()

    class Meta:
        db_table = "users"

    def __str__(self):
        return f"{self.username} ({self.role})"

    @property
    def is_super_admin(self):
        return self.role == Role.SUPER_ADMIN

    @property
    def is_teacher(self):
        return self.role == Role.TEACHER

    @property
    def is_student(self):
        return self.role == Role.STUDENT


def profile_photo_path(instance, filename):
    # A random name per upload: the old photo URL stops working the moment a new one is saved.
    return f"profiles/{instance.user_id}/{uuid.uuid4().hex}.jpg"


class PublicProfile(models.Model):
    """
    The "About me" page a student or teacher writes for themselves (shown at /profile/<role>/<username>).

    Kept in its own table ON PURPOSE: everything in here is allowed to be public, and nothing private
    (phone, e-mail, guardian, roll number) is ever stored here. Marks and attendance are NOT stored here either: they are read
    from the school's records at request time, and only when the student switched that section on. The public API
    serialises only this table plus the class / department name, so private data cannot leak by accident.
    It is hidden until the owner switches `is_public` on (opt-in), and the Super Admin can switch it off.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True, related_name="public_profile")
    headline = models.CharField(max_length=120, blank=True)
    about = models.TextField(max_length=1200, blank=True)
    background = models.TextField(max_length=1500, blank=True)
    talents = models.JSONField(default=list, blank=True)
    interests = models.JSONField(default=list, blank=True)
    achievements = models.TextField(max_length=1500, blank=True)
    website = models.URLField(max_length=200, blank=True)
    photo = models.ImageField(upload_to=profile_photo_path, blank=True, null=True)
    #: Instead of uploading a photo: a public picture link (Google Drive "Anyone with the link", …). Saves storage.
    photo_link = models.URLField(max_length=1000, blank=True)
    #: How the photo sits in its round frame ("x,y,zoom", see content/adjust.py). Blank = centred.
    photo_adjust = models.CharField(max_length=24, blank=True)
    # --- more about me (none of this is sensitive; age and gender stay hidden unless the owner switches them on)
    age = models.PositiveSmallIntegerField(null=True, blank=True)
    show_age = models.BooleanField(default=False)
    gender = models.CharField(max_length=10, blank=True)
    show_gender = models.BooleanField(default=False)
    city = models.CharField(max_length=80, blank=True)
    languages = models.JSONField(default=list, blank=True)
    favorite_subject = models.CharField(max_length=60, blank=True)
    career_goal = models.CharField(max_length=120, blank=True)
    qualification = models.CharField(max_length=120, blank=True)
    quote = models.CharField(max_length=200, blank=True)
    projects = models.TextField(max_length=1500, blank=True)
    social_links = models.JSONField(default=dict, blank=True)
    # --- portfolio (students mainly): all of it is written by the owner and is allowed to be public
    #: [{"name": "Python", "level": 1..5}]
    skills = models.JSONField(default=list, blank=True)
    #: [{"title", "summary", "link" (https), "tags": []}]
    project_list = models.JSONField(default=list, blank=True)
    #: [{"title", "year", "kind": award|certificate|competition|activity|other, "detail"}]
    achievement_items = models.JSONField(default=list, blank=True)
    #: "Currently learning" tags
    learning = models.JSONField(default=list, blank=True)
    #: Which sections a visitor may see, e.g. {"results": true, "attendance": false}. Missing keys use the defaults in
    #: accounts/portfolio.py (everything on except marks and attendance, which the student must switch on).
    visibility = models.JSONField(default=dict, blank=True)
    #: How much of the school's marks a visitor sees IF results are switched on: "summary" (percentages) or "full" (every subject).
    results_mode = models.CharField(max_length=8, default="summary")
    is_public = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "public_profiles"

    def __str__(self):
        return f"Profile of {self.user.username}"


class PrivateDetails(models.Model):
    """
    The PRIVATE side of a profile: phone numbers, e-mail addresses, home address, family and emergency contacts.

    Why a separate table: everything in PublicProfile may be shown to the whole internet, so nothing private is ever
    stored there. This table is the opposite — it is NEVER sent to the public site, to other students, or to a visitor.
    Who may read it is decided on the server (accounts/contacts.py), not in the browser:
      * the owner reads and edits their own;
      * a Teacher or the Super Admin may read any student's or teacher's;
      * only the Super Admin may edit someone else's (to fix a wrong number at the school office).

    Deliberately NOT collected: government ID numbers, religion / caste / category, health conditions, photos of
    documents. A school directory does not need them and keeping less data is the safest data protection.
    """

    BLOOD_GROUPS = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True, related_name="private_details")
    #: [{"label": "Mobile|Home|Work|WhatsApp|Other", "number": "+919876543210", "primary": bool, "whatsapp": bool}] (max 5)
    phones = models.JSONField(default=list, blank=True)
    #: [{"label": "Personal|School|Parent|Other", "email": "a@b.com", "primary": bool}] (max 5)
    emails = models.JSONField(default=list, blank=True)
    #: Family and emergency contacts: [{"name", "relation", "phone", "emergency": bool}] (max 6)
    people = models.JSONField(default=list, blank=True)
    date_of_birth = models.DateField(null=True, blank=True)
    blood_group = models.CharField(max_length=3, blank=True)
    address_line = models.CharField(max_length=200, blank=True)
    town = models.CharField(max_length=80, blank=True)
    district = models.CharField(max_length=60, blank=True)
    state = models.CharField(max_length=60, blank=True)
    pincode = models.CharField(max_length=6, blank=True)
    #: How the school should reach this person first: "call", "whatsapp", "email" or blank (no preference).
    preferred_contact = models.CharField(max_length=10, blank=True)
    #: Free short text, e.g. "after 5 pm" — helps the office call at a good time.
    best_time = models.CharField(max_length=80, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    #: Who saved it last (the owner, or the Super Admin when the office corrected it).
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        db_table = "private_details"

    def __str__(self):
        return f"Private details of {self.user.username}"


class LoginFailure(models.Model):
    """
    Wrong-password counter for ONE username from ONE network address.

    Counting per (username, address) means a stranger who types wrong passwords for a classmate's username only
    blocks THEMSELVES — the real owner, signing in from home or school, is not locked out. (Before, anyone could lock
    any student out just by knowing the username.) A much higher total across all addresses still locks the account
    (see accounts/backends.py), so a spread-out guessing attack is stopped too.
    """

    username = models.CharField(max_length=150, db_index=True)  # lower-case; also stored for names that do not exist
    ip = models.CharField(max_length=64)
    count = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(db_index=True)

    class Meta:
        db_table = "login_failures"
        unique_together = [("username", "ip")]


class PasswordResetRequest(models.Model):
    """
    "I forgot my password" — sent from the login page, answered by the Super Admin.

    Passwords are stored only as one-way hashes, so nobody (not even the Super Admin) can read one; the school office
    sets a new password instead. This model is simply the queue of who is waiting for that.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    #: null when the typed username matches no account (a typo, or a full name / e-mail typed by mistake): the office
    #: still sees it, so the person is not silently ignored.
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True, blank=True, related_name="reset_requests")
    username = models.CharField(max_length=150, blank=True)  # exactly what the person typed
    note = models.CharField(max_length=200, blank=True)  # e.g. "Class 9, roll 12" so the office knows it is really them
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "password_reset_requests"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["user"], condition=models.Q(resolved_at__isnull=True), name="one_open_reset_request_per_user"),
        ]
