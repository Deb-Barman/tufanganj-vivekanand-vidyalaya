"""
Private contact details: several phone numbers, several e-mail addresses, home address, family and emergency contacts.

WHO CAN SEE THIS (enforced here, on the server — the browser is never trusted):
  * the owner (any role) reads and edits their own;
  * a Teacher or the Super Admin may READ any student's or teacher's;
  * only the Super Admin may EDIT someone else's (e.g. to correct a wrong number at the school office);
  * students can never read another person's details, and nothing here is ever part of a public page.

The data lives in its own table (accounts.PrivateDetails) so it cannot leak through the public-profile serializers by
accident. Every response is marked `Cache-Control: no-store` so a shared school computer does not keep a copy.

Deliberately NOT collected: government ID numbers, religion / caste, health conditions, document photos.
"""
from __future__ import annotations

import re
from datetime import date, timedelta

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.db.models import Q
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from notices.serializers import sanitize

from .models import PrivateDetails, Role, User
from .permissions import IsAuthenticatedActiveUser, IsSuperAdminOrTeacher

MAX_PHONES = 5
MAX_EMAILS = 5
MAX_PEOPLE = 6
PHONE_LABELS = ("Mobile", "Home", "Work", "WhatsApp", "Other")
EMAIL_LABELS = ("Personal", "School", "Parent", "Other")
RELATIONS = ("Father", "Mother", "Guardian", "Brother", "Sister", "Grandparent", "Uncle", "Aunt", "Spouse", "Friend", "Other")
PREFERRED = ("", "call", "whatsapp", "email")


# ───────────────────────────── cleaning helpers ─────────────────────────────


def normalize_phone(raw) -> str:
    """
    Any reasonable way of typing a number -> one clean international form ("+919876543210").
    Raises ValueError with a friendly message. Indian numbers need no country code; other countries start with "+".
    """
    v = str(raw or "").strip()
    if not v:
        raise ValueError("Enter a phone number.")
    if re.search(r"[^\d\s()+.\-]", v):
        raise ValueError("Phone numbers can only contain digits, spaces and + - ( ).")
    digits = re.sub(r"\D", "", v)
    international = v.startswith("+")
    if not international and digits.startswith("00"):  # 0091 98765 43210
        international, digits = True, digits[2:]
    if international:
        if not 8 <= len(digits) <= 15:
            raise ValueError("That number has the wrong length. Write it like +91 98765 43210.")
        if digits.startswith("91") and len(digits) == 12 and digits[2] not in "6789":
            raise ValueError("Indian mobile numbers start with 6, 7, 8 or 9.")
        return "+" + digits
    if len(digits) == 10 and digits[0] in "6789":
        return "+91" + digits
    if len(digits) == 11 and digits[0] == "0" and digits[1] != "0":  # 0 + mobile, or an STD landline like 03582 262626
        return "+91" + digits[1:]
    if len(digits) == 12 and digits.startswith("91") and digits[2] in "6789":
        return "+" + digits
    if len(digits) == 10:
        raise ValueError("A 10-digit Indian mobile number starts with 6, 7, 8 or 9. For a landline add the 0 and area code; for another country start with + and the country code.")
    raise ValueError("Write the number like 98765 43210, or with the country code: +91 98765 43210.")


def _one_primary(items: list[dict]) -> list[dict]:
    """Exactly one `primary` entry when the list is not empty (the first one marked, else the first)."""
    seen = False
    for it in items:
        if it["primary"] and not seen:
            seen = True
        else:
            it["primary"] = False
    if items and not seen:
        items[0]["primary"] = True
    return items


def clean_phones(value) -> list[dict]:
    if not isinstance(value, list):
        raise serializers.ValidationError("Phone numbers must be a list.")
    out, seen = [], set()
    for i, it in enumerate(value, 1):
        if not isinstance(it, dict):
            raise serializers.ValidationError(f"Phone {i}: each phone needs a number.")
        if not str(it.get("number") or "").strip():
            continue  # an empty row the form left open
        try:
            number = normalize_phone(it.get("number"))
        except ValueError as exc:
            raise serializers.ValidationError(f"Phone {i}: {exc}") from None
        if number in seen:
            raise serializers.ValidationError(f"Phone {i}: {number} is listed twice.")
        seen.add(number)
        label = it.get("label") if it.get("label") in PHONE_LABELS else "Mobile"
        out.append({"label": label, "number": number, "primary": bool(it.get("primary")), "whatsapp": bool(it.get("whatsapp")) or label == "WhatsApp"})
    if len(out) > MAX_PHONES:
        raise serializers.ValidationError(f"You can keep at most {MAX_PHONES} phone numbers.")
    return _one_primary(out)


def clean_emails(value) -> list[dict]:
    if not isinstance(value, list):
        raise serializers.ValidationError("E-mail addresses must be a list.")
    out, seen = [], set()
    for i, it in enumerate(value, 1):
        if not isinstance(it, dict):
            raise serializers.ValidationError(f"E-mail {i}: each one needs an address.")
        email = str(it.get("email") or "").strip().lower()
        if not email:
            continue
        try:
            if len(email) > 254:
                raise DjangoValidationError("too long")
            validate_email(email)
        except DjangoValidationError:
            raise serializers.ValidationError(f"E-mail {i}: “{email[:60]}” does not look like a valid address.") from None
        if email in seen:
            raise serializers.ValidationError(f"E-mail {i}: {email} is listed twice.")
        seen.add(email)
        label = it.get("label") if it.get("label") in EMAIL_LABELS else "Personal"
        out.append({"label": label, "email": email, "primary": bool(it.get("primary"))})
    if len(out) > MAX_EMAILS:
        raise serializers.ValidationError(f"You can keep at most {MAX_EMAILS} e-mail addresses.")
    return _one_primary(out)


def clean_people(value) -> list[dict]:
    if not isinstance(value, list):
        raise serializers.ValidationError("Family contacts must be a list.")
    out = []
    for i, it in enumerate(value, 1):
        if not isinstance(it, dict):
            raise serializers.ValidationError(f"Contact {i}: each one needs a name and a phone number.")
        name = sanitize(str(it.get("name") or "")).strip()
        raw_phone = str(it.get("phone") or "").strip()
        if not name and not raw_phone:
            continue
        if not name:
            raise serializers.ValidationError(f"Contact {i}: add the person's name.")
        if len(name) > 80:
            raise serializers.ValidationError(f"Contact {i}: the name can be at most 80 characters.")
        try:
            phone = normalize_phone(raw_phone)
        except ValueError as exc:
            raise serializers.ValidationError(f"Contact {i} ({name}): {exc}") from None
        relation = it.get("relation") if it.get("relation") in RELATIONS else "Other"
        out.append({"name": name, "relation": relation, "phone": phone, "emergency": bool(it.get("emergency"))})
    if len(out) > MAX_PEOPLE:
        raise serializers.ValidationError(f"You can keep at most {MAX_PEOPLE} family or emergency contacts.")
    return out


def _text(value, label: str, limit: int) -> str:
    value = sanitize(str(value or "").strip())
    if len(value) > limit:
        raise serializers.ValidationError(f"{label}: at most {limit} characters.")
    return value


class PrivateDetailsSerializer(serializers.ModelSerializer):
    """What the owner (or the Super Admin) may write. Everything is validated and cleaned on the server."""

    class Meta:
        model = PrivateDetails
        fields = [
            "phones", "emails", "people", "date_of_birth", "blood_group", "address_line", "town", "district", "state", "pincode",
            "preferred_contact", "best_time", "updated_at",
        ]
        read_only_fields = ["updated_at"]
        extra_kwargs = {"date_of_birth": {"required": False, "allow_null": True}}

    def validate_phones(self, v):
        return clean_phones(v)

    def validate_emails(self, v):
        return clean_emails(v)

    def validate_people(self, v):
        return clean_people(v)

    def validate_date_of_birth(self, v):
        if v is None:
            return v
        today = date.today()
        if v > today - timedelta(days=365 * 3) or v < today - timedelta(days=365 * 100):
            raise serializers.ValidationError("That date of birth does not look right.")
        return v

    def validate_blood_group(self, v):
        v = (v or "").strip().upper()
        if v not in PrivateDetails.BLOOD_GROUPS:
            raise serializers.ValidationError("Choose a blood group from the list, or leave it empty.")
        return v

    def validate_address_line(self, v):
        return _text(v, "Address", 200)

    def validate_town(self, v):
        return _text(v, "Town / village", 80)

    def validate_district(self, v):
        return _text(v, "District", 60)

    def validate_state(self, v):
        return _text(v, "State", 60)

    def validate_pincode(self, v):
        v = (v or "").strip()
        if v and not re.fullmatch(r"\d{6}", v):
            raise serializers.ValidationError("A PIN code has 6 digits.")
        return v

    def validate_preferred_contact(self, v):
        v = (v or "").strip().lower()
        if v not in PREFERRED:
            raise serializers.ValidationError("Choose call, WhatsApp or e-mail.")
        return v

    def validate_best_time(self, v):
        return _text(v, "Best time to reach", 80)


# ───────────────────────────── reading / seeding / syncing ─────────────────────────────


def _seed_phones(user: User) -> list[dict]:
    if not user.phone:
        return []
    try:
        number = normalize_phone(user.phone)
    except ValueError:
        number = user.phone  # keep what the office typed; saving will ask the person to fix the format
    return [{"label": "Mobile", "number": number, "primary": True, "whatsapp": False}]


def _seed_emails(user: User) -> list[dict]:
    return [{"label": "Personal", "email": user.email.strip().lower(), "primary": True}] if user.email else []


def ensure_details(user: User) -> PrivateDetails:
    """The user's row, created on first use and pre-filled with the phone/e-mail the school office already had."""
    d = PrivateDetails.objects.filter(user=user).first()
    if d is None:
        d = PrivateDetails.objects.create(user=user, phones=_seed_phones(user), emails=_seed_emails(user))
    return d


def sync_user_primary(user: User, d: PrivateDetails, *, phones: bool = True, emails: bool = True) -> None:
    """
    Keep User.phone / User.email equal to the PRIMARY entries, so older screens (Accounts, bulk import) stay correct.
    The Super Admin's e-mail is also their login name, so it is never changed from here.
    """
    changed = []
    if phones:
        number = next((p["number"] for p in d.phones if p.get("primary")), "")[:20]
        if user.phone != number:
            user.phone = number
            changed.append("phone")
    if emails and user.role != Role.SUPER_ADMIN:
        email = next((e["email"] for e in d.emails if e.get("primary")), "")
        if (user.email or "") != email:
            user.email = email
            changed.append("email")
    if changed:
        user.save(update_fields=changed + ["updated_at"])


def adopt_user_fields(user: User) -> None:
    """The Super Admin changed User.phone / User.email in Accounts: make those the primary entries here too."""
    d = PrivateDetails.objects.filter(user=user).first()
    if d is None:
        return  # nothing stored yet: the first read seeds from the user's fields anyway
    changed = False
    phones = [dict(p) for p in d.phones]
    cur = next((i for i, p in enumerate(phones) if p.get("primary")), None)
    if user.phone:
        try:
            number = normalize_phone(user.phone)
        except ValueError:
            number = None
        if number and not (cur is not None and phones[cur]["number"] == number):
            existing = next((i for i, p in enumerate(phones) if p["number"] == number), None)
            for p in phones:
                p["primary"] = False
            if existing is not None:
                phones[existing]["primary"] = True
            elif cur is not None:
                phones[cur].update(number=number, primary=True)
            elif len(phones) < MAX_PHONES:
                phones.insert(0, {"label": "Mobile", "number": number, "primary": True, "whatsapp": False})
            changed = True
    elif cur is not None:
        phones.pop(cur)
        changed = True
    if changed:
        d.phones = _one_primary(phones)

    if user.role != Role.SUPER_ADMIN:
        emails = [dict(e) for e in d.emails]
        cur = next((i for i, e in enumerate(emails) if e.get("primary")), None)
        email = (user.email or "").strip().lower()
        echanged = False
        if email:
            if not (cur is not None and emails[cur]["email"] == email):
                existing = next((i for i, e in enumerate(emails) if e["email"] == email), None)
                for e in emails:
                    e["primary"] = False
                if existing is not None:
                    emails[existing]["primary"] = True
                elif cur is not None:
                    emails[cur].update(email=email, primary=True)
                elif len(emails) < MAX_EMAILS:
                    emails.insert(0, {"label": "Personal", "email": email, "primary": True})
                echanged = True
        elif cur is not None:
            emails.pop(cur)
            echanged = True
        if echanged:
            d.emails = _one_primary(emails)
            changed = True
    if changed:
        d.save(update_fields=["phones", "emails", "updated_at"])


def _school_record(user: User) -> dict:
    """What the school office itself has on file (read-only here): class and roll, guardian, department."""
    rec: dict = {"class_label": None, "roll_number": "", "guardian_name": "", "guardian_contact": "", "department": "", "is_alumni": False}
    sp = getattr(user, "student_profile", None)
    if user.role == Role.STUDENT and sp is not None:
        rec.update(class_label=str(sp.school_class) if sp.school_class else None, roll_number=sp.roll_number, guardian_name=sp.guardian_name, guardian_contact=sp.guardian_contact, is_alumni=sp.is_alumni)
    tp = getattr(user, "teacher_profile", None)
    if user.role == Role.TEACHER and tp is not None:
        rec["department"] = tp.department or ""
    return rec


def payload(user: User, d: PrivateDetails | None = None) -> dict:
    """One person's private details, exactly as the API sends them (seeded from the school's record when nothing is stored)."""
    if d is None:
        d = getattr(user, "private_details", None)
    phones = list(d.phones) if d and d.phones else (_seed_phones(user) if not d else [])
    emails = list(d.emails) if d and d.emails else (_seed_emails(user) if not d else [])
    if d is not None and not d.phones and not d.emails and (user.phone or user.email):
        # a stored row that is still empty (nothing typed yet) shows what the office already had
        phones, emails = _seed_phones(user), _seed_emails(user)
    by = getattr(d, "updated_by", None) if d else None
    return {
        "user_id": str(user.pk),
        "username": user.username,
        "full_name": user.full_name,
        "role": user.role,
        "is_active_account": user.is_active_account,
        "phones": phones,
        "emails": emails,
        "people": list(d.people) if d else [],
        "date_of_birth": d.date_of_birth.isoformat() if d and d.date_of_birth else None,
        "blood_group": d.blood_group if d else "",
        "address_line": d.address_line if d else "",
        "town": d.town if d else "",
        "district": d.district if d else "",
        "state": d.state if d else "",
        "pincode": d.pincode if d else "",
        "preferred_contact": d.preferred_contact if d else "",
        "best_time": d.best_time if d else "",
        "updated_at": d.updated_at.isoformat() if d else None,
        "updated_by_name": by.full_name if by else None,
        "updated_by_office": bool(by and by.role == Role.SUPER_ADMIN),
        "school_record": _school_record(user),
    }


def _private(resp: Response) -> Response:
    resp["Cache-Control"] = "no-store"
    resp["Vary"] = "Authorization"
    return resp


# ───────────────────────────── views ─────────────────────────────


class MyContactView(APIView):
    """GET / PATCH /api/auth/me/contact/ — the signed-in person's own private details (all three roles)."""

    permission_classes = [IsAuthenticatedActiveUser]

    def get(self, request):
        user = User.objects.select_related("private_details__updated_by", "student_profile__school_class", "teacher_profile").get(pk=request.user.pk)
        return _private(Response(payload(user)))

    @transaction.atomic
    def patch(self, request):
        d = ensure_details(request.user)
        ser = PrivateDetailsSerializer(d, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save(updated_by=request.user)
        d.refresh_from_db()
        sync_user_primary(request.user, d, phones="phones" in ser.validated_data, emails="emails" in ser.validated_data)
        return _private(Response(payload(request.user, d)))


def _people_queryset():
    """Students and teachers only: the Super Admin's own details are never listed for anyone else."""
    return User.objects.filter(role__in=[Role.STUDENT, Role.TEACHER]).select_related("private_details__updated_by", "student_profile__school_class", "teacher_profile")


class ContactDirectoryView(APIView):
    """
    GET /api/auth/contacts/ — Teacher or Super Admin: the school's contact directory.
    Filters: ?role=student|teacher  ?school_class=<id>|none  ?search=<name / username / roll>  ?alumni=show  ?page= &page_size=
    """

    permission_classes = [IsSuperAdminOrTeacher]

    def get(self, request):
        qs = _people_queryset().filter(is_active_account=True)
        role = (request.query_params.get("role") or "").lower()
        if role == "student":
            qs = qs.filter(role=Role.STUDENT)
        elif role == "teacher":
            qs = qs.filter(role=Role.TEACHER)
        school_class = request.query_params.get("school_class")
        if school_class == "none":
            qs = qs.filter(role=Role.STUDENT, student_profile__school_class__isnull=True)
        elif school_class:
            try:
                qs = qs.filter(role=Role.STUDENT, student_profile__school_class_id=school_class)
            except (ValueError, DjangoValidationError):
                qs = qs.none()
        if request.query_params.get("alumni") != "show":
            qs = qs.exclude(role=Role.STUDENT, student_profile__is_alumni=True)
        search = (request.query_params.get("search") or "").strip()[:80]
        if search:
            qs = qs.filter(Q(full_name__icontains=search) | Q(username__icontains=search) | Q(student_profile__roll_number__icontains=search))
        qs = qs.order_by("role", "student_profile__school_class__name", "student_profile__school_class__stream", "full_name")

        no_phone = qs.filter(phone="").filter(Q(private_details__isnull=True) | Q(private_details__phones=[])).count()
        no_email = qs.filter(email="").filter(Q(private_details__isnull=True) | Q(private_details__emails=[])).count()

        from config.pagination import StandardPagination

        paginator = StandardPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        data = paginator.get_paginated_response([payload(u) for u in page]).data
        data["summary"] = {"no_phone": no_phone, "no_email": no_email}
        return _private(Response(data))


class ContactDetailView(APIView):
    """GET (Teacher or Super Admin) / PATCH (Super Admin only) /api/auth/contacts/<user id>/"""

    def get_permissions(self):
        return [IsSuperAdminOrTeacher()]

    def _user(self, pk):
        user = _people_queryset().filter(pk=pk).first()
        if user is None:
            from rest_framework.exceptions import NotFound

            raise NotFound("Person not found.")
        return user

    def get(self, request, pk):
        return _private(Response(payload(self._user(pk))))

    @transaction.atomic
    def patch(self, request, pk):
        if not request.user.is_super_admin:
            raise PermissionDenied("Only the Super Admin can change someone else's contact details.")
        user = self._user(pk)
        d = ensure_details(user)
        ser = PrivateDetailsSerializer(d, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save(updated_by=request.user)
        d.refresh_from_db()
        sync_user_primary(user, d, phones="phones" in ser.validated_data, emails="emails" in ser.validated_data)
        return _private(Response(payload(user, d), status=status.HTTP_200_OK))
