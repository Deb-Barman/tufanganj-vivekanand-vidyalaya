from decimal import Decimal

from rest_framework import serializers

from accounts.models import Role, User
from accounts.profiles import faculty_card
from content.serializers import LinkOrUploadMixin

from .models import (
    AcademicSession,
    Attendance,
    TeacherAttendance,
    Exam,
    Homework,
    Marksheet,
    Project,
    Result,
    SchoolClass,
    StudentProfile,
    Subject,
    TeacherProfile,
    TimetableEntry,
)


class AcademicSessionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AcademicSession
        fields = ["id", "label", "is_current", "start_date", "working_days", "attendance_min_percent", "ranking_visible", "ranking_top"]
        extra_kwargs = {
            "working_days": {"min_value": 1, "max_value": 366},
            "attendance_min_percent": {"min_value": 1, "max_value": 100},
            "ranking_top": {"min_value": 0, "max_value": 50},
        }

    # Only one session can be "current" — marking one unmarks the rest.
    def create(self, validated_data):
        obj = super().create(validated_data)
        if obj.is_current:
            AcademicSession.objects.exclude(pk=obj.pk).update(is_current=False)
        return obj

    def update(self, instance, validated_data):
        obj = super().update(instance, validated_data)
        if obj.is_current:
            AcademicSession.objects.exclude(pk=obj.pk).update(is_current=False)
        return obj


class SchoolClassSerializer(serializers.ModelSerializer):
    class Meta:
        model = SchoolClass
        fields = ["id", "name", "stream", "session"]


class SubjectSerializer(serializers.ModelSerializer):
    class Meta:
        model = Subject
        fields = ["id", "name", "school_class"]


class TeacherProfileSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    #: The teacher's own "My profile" (photo, headline, qualification…) when they have published it, else null.
    profile = serializers.SerializerMethodField()

    class Meta:
        model = TeacherProfile
        fields = ["user", "full_name", "department", "bio", "years_experience", "subjects_taught", "profile"]
        read_only_fields = ["user"]

    def get_profile(self, obj):
        return faculty_card(obj.user, self.context.get("request"))


class PublicTeacherSerializer(serializers.ModelSerializer):
    """Faculty page on the open website: no internal user ID."""

    full_name = serializers.CharField(source="user.full_name", read_only=True)
    subjects = serializers.SerializerMethodField()
    profile = serializers.SerializerMethodField()

    class Meta:
        model = TeacherProfile
        fields = ["full_name", "department", "bio", "years_experience", "subjects", "profile"]
        read_only_fields = fields

    def get_subjects(self, obj):
        return sorted({s.name for s in obj.subjects_taught.all()})

    def get_profile(self, obj):
        return faculty_card(obj.user, self.context.get("request"))


class StudentProfileSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    username = serializers.CharField(source="user.username", read_only=True)

    class Meta:
        model = StudentProfile
        fields = ["user", "full_name", "username", "school_class", "roll_number", "guardian_name", "guardian_contact", "is_alumni"]
        read_only_fields = ["user", "is_alumni"]


class AttendanceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Attendance
        fields = ["id", "student", "date", "status", "marked_by", "created_at"]
        read_only_fields = ["id", "marked_by", "created_at"]

    def validate(self, attrs):
        # Belt-and-suspenders: even though the view queryset already scopes
        # a student to their own rows for read, this blocks a write attempt
        # at the serializer level too, in case a future view reuses this
        # serializer without re-checking.
        request = self.context.get("request")
        if request and request.user.is_student:
            raise serializers.ValidationError("Students cannot record attendance.")
        return attrs


class ResultSerializer(serializers.ModelSerializer):
    class Meta:
        model = Result
        fields = ["id", "student", "subject", "session", "term", "marks_obtained", "full_marks", "recorded_by", "created_at"]
        read_only_fields = ["id", "recorded_by", "created_at"]

    def validate(self, attrs):
        request = self.context.get("request")
        if request and request.user.is_student:
            raise serializers.ValidationError("Students cannot record results.")
        marks = attrs.get("marks_obtained", getattr(self.instance, "marks_obtained", None))
        full = attrs.get("full_marks", getattr(self.instance, "full_marks", Decimal("100")))
        if marks is not None and full is not None and marks > full:
            raise serializers.ValidationError("Marks obtained cannot exceed full marks.")
        if marks is not None and marks < 0:
            raise serializers.ValidationError("Marks obtained cannot be negative.")
        return attrs


MAX_MARKSHEET_SIZE = 10 * 1024 * 1024  # 10 MB
# Real first bytes of the formats accepted for a marksheet: PDF, PNG, JPEG, WebP.
_MARKSHEET_SIGNATURES = (b"%PDF-", b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")


class MarksheetSerializer(LinkOrUploadMixin, serializers.ModelSerializer):
    """A marksheet is an uploaded PDF/photo OR a pasted share link (Google Drive, Dropbox…). `file` always holds the address to open."""

    upload_field, link_field, link_kind = "file", "file_link", "file"
    file_link = serializers.CharField(required=False, allow_blank=True, max_length=1000)

    class Meta:
        model = Marksheet
        fields = ["id", "student", "session", "file", "file_link", "generated_at"]
        read_only_fields = ["id", "generated_at"]

    def validate_file(self, file):
        """Marksheets are shown to students, so accept only a real PDF or photo (never HTML/SVG/executables)."""
        if file is None:
            return file
        if file.size > MAX_MARKSHEET_SIZE:
            raise serializers.ValidationError("File must be under 10 MB.")
        if not str(getattr(file, "name", "")).lower().endswith((".pdf", ".png", ".jpg", ".jpeg", ".webp")):
            raise serializers.ValidationError("The file name must end in .pdf, .png, .jpg, .jpeg or .webp.")
        head = file.read(12)
        file.seek(0)
        is_webp = head[:4] == b"RIFF" and head[8:12] == b"WEBP"
        if not (head.startswith(_MARKSHEET_SIGNATURES) or is_webp):
            raise serializers.ValidationError("Upload a PDF, PNG, JPEG or WebP file.")
        return file


class _AttendanceRecord(serializers.Serializer):
    student = serializers.PrimaryKeyRelatedField(queryset=StudentProfile.objects.all())
    status = serializers.ChoiceField(choices=Attendance.Status.choices)


class BulkAttendanceSerializer(serializers.Serializer):
    date = serializers.DateField()
    records = _AttendanceRecord(many=True, allow_empty=False, max_length=300)


def _check_teacher(user):
    if not user.is_teacher:
        raise serializers.ValidationError("Teacher attendance can only be recorded for a Teacher account.")
    if not user.is_active_account:
        raise serializers.ValidationError("That teacher account is disabled.")
    return user


def _check_not_future(value):
    from django.utils import timezone

    if value > timezone.localdate():
        raise serializers.ValidationError("Attendance cannot be recorded for a future date.")
    return value


class TeacherAttendanceSerializer(serializers.ModelSerializer):
    teacher_name = serializers.CharField(source="teacher.full_name", read_only=True)

    class Meta:
        model = TeacherAttendance
        fields = ["id", "teacher", "teacher_name", "date", "status", "marked_by", "created_at"]
        read_only_fields = ["id", "marked_by", "created_at"]

    def validate_teacher(self, user):
        return _check_teacher(user)

    def validate_date(self, value):
        return _check_not_future(value)


class _TeacherAttendanceRecord(serializers.Serializer):
    teacher = serializers.PrimaryKeyRelatedField(queryset=User.objects.filter(role=Role.TEACHER))
    status = serializers.ChoiceField(choices=TeacherAttendance.Status.choices)

    def validate_teacher(self, user):
        return _check_teacher(user)


class BulkTeacherAttendanceSerializer(serializers.Serializer):
    date = serializers.DateField()
    records = _TeacherAttendanceRecord(many=True, allow_empty=False, max_length=300)

    def validate_date(self, value):
        return _check_not_future(value)


class _ResultRecord(serializers.Serializer):
    student = serializers.PrimaryKeyRelatedField(queryset=StudentProfile.objects.all())
    marks_obtained = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=Decimal("0"))


class BulkResultSerializer(serializers.Serializer):
    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.all())
    session = serializers.PrimaryKeyRelatedField(queryset=AcademicSession.objects.all())
    term = serializers.ChoiceField(choices=Result.Term.choices, default=Result.Term.SEM1)
    full_marks = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=Decimal("1"), default=Decimal("100"))
    records = _ResultRecord(many=True, allow_empty=False, max_length=300)

    def validate(self, attrs):
        for rec in attrs["records"]:
            if rec["marks_obtained"] > attrs["full_marks"]:
                raise serializers.ValidationError("Marks obtained cannot exceed full marks.")
        return attrs



def _plain(value: str) -> str:
    from notices.serializers import sanitize

    return sanitize((value or "").strip())


class TimetableEntrySerializer(serializers.ModelSerializer):
    subject_name = serializers.CharField(source="subject.name", read_only=True, default="")
    teacher_name = serializers.CharField(source="teacher.full_name", read_only=True, default="")

    class Meta:
        model = TimetableEntry
        fields = ["id", "school_class", "weekday", "period", "start_time", "end_time", "subject", "subject_name", "label", "teacher", "teacher_name", "room"]
        read_only_fields = ["id"]
        validators = []  # unique (class, weekday, period) is checked below for a friendlier message

    def validate_label(self, v):
        return _plain(v)

    def validate_room(self, v):
        return _plain(v)

    def validate(self, attrs):
        inst = self.instance
        get = lambda k: attrs.get(k, getattr(inst, k, None))  # noqa: E731
        if get("end_time") <= get("start_time"):
            raise serializers.ValidationError("End time must be after the start time.")
        if not get("subject") and not get("label"):
            raise serializers.ValidationError("Choose a subject, or type a label such as “Break”.")
        if get("subject") and get("subject").school_class_id != get("school_class").id:
            raise serializers.ValidationError("That subject belongs to a different class.")
        if get("teacher") and get("teacher").role != "TEACHER":
            raise serializers.ValidationError("The chosen person is not a teacher.")
        clash = TimetableEntry.objects.filter(school_class=get("school_class"), weekday=get("weekday"), period=get("period"))
        if inst:
            clash = clash.exclude(pk=inst.pk)
        if clash.exists():
            raise serializers.ValidationError("That period already exists for this class on this day.")
        return attrs


class WorkProgress(serializers.Serializer):
    """
    What a student and a teacher see about the tick on a homework / project item.
    Student: done (ticked), status none | submitted | approved, progress 0 | 50 | 100.
    Staff: submitted (ticked, incl. approved), approved, class_size.
    """

    done = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    progress = serializers.SerializerMethodField()
    submitted = serializers.SerializerMethodField()
    approved = serializers.SerializerMethodField()
    class_size = serializers.SerializerMethodField()

    def _mine(self, obj):
        """The student's own completion of this item (None if not ticked) — from the list's prefetch when there is one."""
        user = self.context["request"].user
        mine = self.context.get("mine")
        if mine is not None:
            return mine.get(obj.id)
        return obj.completions.filter(student__user=user).first()

    def _is_student(self):
        return bool(getattr(self.context["request"].user, "is_student", False))

    def get_done(self, obj):
        return self._mine(obj) is not None if self._is_student() else None

    def get_status(self, obj):
        if not self._is_student():
            return None
        c = self._mine(obj)
        return c.status if c else "none"

    def get_progress(self, obj):
        if not self._is_student():
            return None
        c = self._mine(obj)
        return c.progress if c else 0

    def get_submitted(self, obj):
        return None if self._is_student() else obj.completions.count()

    def get_approved(self, obj):
        return None if self._is_student() else obj.completions.filter(approved_at__isnull=False).count()

    def get_class_size(self, obj):
        return None if self._is_student() else obj.school_class.students.count()


class HomeworkSerializer(WorkProgress, serializers.ModelSerializer):
    subject_name = serializers.CharField(source="subject.name", read_only=True)
    class_name = serializers.CharField(source="school_class.name", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")
    phase = serializers.SerializerMethodField()
    can_tick = serializers.SerializerMethodField()
    start_date = serializers.DateField(required=False, allow_null=True)

    class Meta:
        model = Homework
        fields = ["id", "school_class", "class_name", "subject", "subject_name", "title", "details", "start_date", "due_date", "phase", "can_tick", "created_by", "created_by_name", "created_at", "done", "status", "progress", "submitted", "approved", "class_size"]
        read_only_fields = ["id", "created_by", "created_at"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Homework set before start dates existed opens from the day it was created.
        data["start_date"] = data.get("start_date") or str(instance.opens_on)
        return data

    def get_phase(self, obj):
        return obj.phase()

    def get_can_tick(self, obj):
        """True only for a student while the homework is inside its start–end window."""
        user = self.context["request"].user
        return bool(getattr(user, "is_student", False)) and obj.phase() == "open"

    def validate_title(self, v):
        v = _plain(v)
        if not v:
            raise serializers.ValidationError("Title cannot be empty.")
        return v

    def validate_details(self, v):
        return _plain(v)

    def validate(self, attrs):
        inst = self.instance
        subject = attrs.get("subject", getattr(inst, "subject", None))
        klass = attrs.get("school_class", getattr(inst, "school_class", None))
        if subject and klass and subject.school_class_id != klass.id:
            raise serializers.ValidationError("That subject belongs to a different class.")
        due = attrs.get("due_date", getattr(inst, "due_date", None))
        start = attrs["start_date"] if "start_date" in attrs else getattr(inst, "start_date", None)
        if start and due and start > due:
            raise serializers.ValidationError({"due_date": "The end date cannot be before the start date."})
        return attrs

    def create(self, validated_data):
        from django.utils import timezone

        if not validated_data.get("start_date"):
            validated_data["start_date"] = timezone.localdate()
        return super().create(validated_data)


class ProjectSerializer(WorkProgress, serializers.ModelSerializer):
    """A project for one class (optionally one semester and subject), with a start date and a deadline."""

    subject_name = serializers.CharField(source="subject.name", read_only=True, default="")
    class_name = serializers.CharField(source="school_class.name", read_only=True)
    term_label = serializers.CharField(source="get_term_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default="")
    phase = serializers.SerializerMethodField()
    can_tick = serializers.SerializerMethodField()
    term = serializers.ChoiceField(choices=Result.Term.choices, required=False, allow_blank=True)
    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.all(), required=False, allow_null=True)

    class Meta:
        model = Project
        fields = [
            "id", "school_class", "class_name", "subject", "subject_name", "term", "term_label", "title", "details",
            "start_date", "due_date", "phase", "can_tick", "created_by", "created_by_name", "created_at", "done", "status", "progress", "submitted", "approved", "class_size",
        ]
        read_only_fields = ["id", "created_by", "created_at"]

    def get_phase(self, obj):
        return obj.phase()

    def get_can_tick(self, obj):
        user = self.context["request"].user
        return bool(getattr(user, "is_student", False)) and obj.phase() == "open"

    def validate_title(self, v):
        v = _plain(v)
        if not v:
            raise serializers.ValidationError("Title cannot be empty.")
        return v

    def validate_details(self, v):
        return _plain(v)

    def validate(self, attrs):
        inst = self.instance
        subject = attrs["subject"] if "subject" in attrs else getattr(inst, "subject", None)
        klass = attrs.get("school_class", getattr(inst, "school_class", None))
        if subject and klass and subject.school_class_id != klass.id:
            raise serializers.ValidationError({"subject": "That subject belongs to a different class."})
        start = attrs.get("start_date", getattr(inst, "start_date", None))
        due = attrs.get("due_date", getattr(inst, "due_date", None))
        if start and due and start > due:
            raise serializers.ValidationError({"due_date": "The deadline cannot be before the start date."})
        return attrs


class ExamSerializer(serializers.ModelSerializer):
    subject_name = serializers.CharField(source="subject.name", read_only=True)
    class_name = serializers.CharField(source="school_class.name", read_only=True)

    class Meta:
        model = Exam
        fields = ["id", "school_class", "class_name", "subject", "subject_name", "name", "date", "start_time", "room", "created_by"]
        read_only_fields = ["id", "created_by"]

    def validate_name(self, v):
        v = _plain(v)
        if not v:
            raise serializers.ValidationError("Exam name cannot be empty.")
        return v

    def validate_room(self, v):
        return _plain(v)

    def validate(self, attrs):
        inst = self.instance
        subject = attrs.get("subject", getattr(inst, "subject", None))
        klass = attrs.get("school_class", getattr(inst, "school_class", None))
        if subject and klass and subject.school_class_id != klass.id:
            raise serializers.ValidationError("That subject belongs to a different class.")
        return attrs
