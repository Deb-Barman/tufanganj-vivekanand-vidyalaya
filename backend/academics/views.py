import uuid

from django.db import transaction
from django.utils import timezone
from rest_framework import generics, serializers as drf_serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny

from accounts.models import Role, User
from accounts.permissions import IsAuthenticatedActiveUser, IsSuperAdmin, IsSuperAdminOrReadOnly, IsSuperAdminOrTeacher

from .enrollment import class_ids_for
from .ranking import ALL as RANK_ALL, ClassRanking
from .models import (
    AcademicSession,
    Attendance,
    ClassEnrollment,
    Exam,
    Homework,
    HomeworkCompletion,
    Marksheet,
    Project,
    ProjectCompletion,
    PromotionBatch,
    Result,
    SchoolClass,
    StudentProfile,
    Subject,
    TeacherAttendance,
    TeacherProfile,
    TimetableEntry,
)
from .serializers import (
    AcademicSessionSerializer,
    ExamSerializer,
    HomeworkSerializer,
    TimetableEntrySerializer,
    AttendanceSerializer,
    BulkAttendanceSerializer,
    BulkResultSerializer,
    BulkTeacherAttendanceSerializer,
    MarksheetSerializer,
    ProjectSerializer,
    PublicTeacherSerializer,
    ResultSerializer,
    SchoolClassSerializer,
    StudentProfileSerializer,
    SubjectSerializer,
    TeacherAttendanceSerializer,
    TeacherProfileSerializer,
)


# --- Reference data: sessions/classes/subjects — read for any active user, write Super-Admin-only ---

class AcademicSessionListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = AcademicSessionSerializer
    queryset = AcademicSession.objects.all()


class AcademicSessionDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = AcademicSessionSerializer
    queryset = AcademicSession.objects.all()


class SchoolClassListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = SchoolClassSerializer

    def get_queryset(self):
        qs = SchoolClass.objects.select_related("session")
        session = self.request.query_params.get("session")
        return qs.filter(session_id=session) if session else qs


class SchoolClassDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = SchoolClassSerializer
    queryset = SchoolClass.objects.all()


class SubjectListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = SubjectSerializer

    def get_queryset(self):
        qs = Subject.objects.select_related("school_class")
        school_class = self.request.query_params.get("school_class")
        return qs.filter(school_class_id=school_class) if school_class else qs


class SubjectDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = SubjectSerializer
    queryset = Subject.objects.all()


# --- Teacher directory: a public read for the website's Faculty section
# (teacher name/department/bio are meant to be public, like a staff page —
# distinct from student data, which is never public), plus an authenticated
# list for the portal and a self-edit endpoint for the teacher's own row. ---

class PublicTeacherListView(generics.ListAPIView):
    permission_classes = [AllowAny]
    serializer_class = PublicTeacherSerializer
    queryset = TeacherProfile.objects.select_related("user", "user__public_profile").prefetch_related("subjects_taught").all()


class TeacherProfileListView(generics.ListAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = TeacherProfileSerializer
    queryset = TeacherProfile.objects.select_related("user", "user__public_profile").all()


class TeacherProfileDetailView(generics.RetrieveUpdateAPIView):
    """Super Admin edits any teacher's department / bio / subjects (teachers edit their own via /teachers/me/)."""

    permission_classes = [IsSuperAdmin]
    serializer_class = TeacherProfileSerializer
    queryset = TeacherProfile.objects.select_related("user")


class MyTeacherProfileView(generics.RetrieveUpdateAPIView):
    """A teacher can view/edit only their own profile (bio, department)."""

    permission_classes = [IsSuperAdminOrTeacher]
    serializer_class = TeacherProfileSerializer

    def get_object(self):
        if self.request.user.is_teacher:
            obj, _ = TeacherProfile.objects.get_or_create(user=self.request.user)
            return obj
        raise PermissionDenied("Only teachers have a teacher profile to edit here.")


# --- Student profiles: staff can list (needed to pick a student when marking
# attendance/results); only the Super Admin can edit class/roll/guardian. A
# student sees only their own. Profiles are created automatically when a
# Student account is created (academics/signals.py). ---

class StudentProfileListView(generics.ListAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = StudentProfileSerializer

    def get_queryset(self):
        user = self.request.user
        qs = StudentProfile.objects.select_related("user", "school_class")
        if user.is_super_admin or user.is_teacher:
            qs = qs.filter(user__is_active_account=True)
            school_class = self.request.query_params.get("school_class")
            if school_class == "none":
                qs = qs.filter(school_class__isnull=True)
            elif school_class:
                qs = qs.filter(school_class_id=school_class)
            alumni = self.request.query_params.get("alumni")
            if alumni == "only":
                qs = qs.filter(is_alumni=True)
            elif alumni == "hide":
                qs = qs.filter(is_alumni=False)
            search = (self.request.query_params.get("search") or "").strip()
            if search:
                from django.db.models import Q
                qs = qs.filter(Q(user__full_name__icontains=search) | Q(roll_number__icontains=search) | Q(user__username__icontains=search))
            return qs
        return qs.filter(user=user)


class StudentProfileDetailView(generics.RetrieveUpdateAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = StudentProfileSerializer

    def get_permissions(self):
        # Reads: any active user (queryset below scopes students to themselves).
        # Writes: Super Admin only.
        if self.request.method in ("PUT", "PATCH"):
            return [IsSuperAdmin()]
        return [IsAuthenticatedActiveUser()]

    def get_queryset(self):
        user = self.request.user
        qs = StudentProfile.objects.select_related("user", "school_class")
        if user.is_super_admin or user.is_teacher:
            return qs
        return qs.filter(user=user)


# --- Attendance: THE key security boundary. A student's queryset is
# filtered to their own profile ONLY — never trust a query param for this. ---

class AttendanceListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = AttendanceSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_super_admin or user.is_teacher:
            qs = Attendance.objects.select_related("student__user").all()
            # Optional filter by student, but only staff may use it — a
            # student can never widen their own query via ?student=<other-id>
            # because the branch below overrides this entirely for students.
            student_id = self.request.query_params.get("student")
            if student_id:
                qs = qs.filter(student_id=student_id)
            date = self.request.query_params.get("date")
            if date:
                qs = qs.filter(date=date)
            school_class = self.request.query_params.get("school_class")
            if school_class:
                qs = qs.filter(student__school_class_id=school_class)
            return qs
        # Student: hard-scoped to their own profile, ignoring any query params.
        return Attendance.objects.filter(student__user=user)

    def create(self, request, *args, **kwargs):
        if request.user.is_student:
            raise PermissionDenied("Students cannot record attendance.")
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        if self.request.user.is_student:
            raise PermissionDenied("Students cannot record attendance.")
        serializer.save(marked_by=self.request.user)


class AttendanceDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrTeacher]
    serializer_class = AttendanceSerializer
    queryset = Attendance.objects.all()


# --- Teacher attendance: the Super Admin takes it (like a class register for staff). A teacher may read
# their OWN days only; students have no access at all. ---

class TeacherAttendanceListView(generics.ListAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = TeacherAttendanceSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_super_admin:
            qs = TeacherAttendance.objects.select_related("teacher").all()
            p = self.request.query_params
            if p.get("teacher"):
                qs = qs.filter(teacher_id=p["teacher"])
            if p.get("date"):
                qs = qs.filter(date=p["date"])
            month = p.get("month", "")  # YYYY-MM
            if len(month) == 7 and month[:4].isdigit() and month[5:].isdigit():
                qs = qs.filter(date__year=int(month[:4]), date__month=int(month[5:]))
            return qs
        if user.is_teacher:
            # Hard-scoped to the caller: a query param can never widen this.
            return TeacherAttendance.objects.filter(teacher=user)
        raise PermissionDenied("Students cannot view teacher attendance.")


class TeacherAttendanceDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdmin]
    serializer_class = TeacherAttendanceSerializer
    queryset = TeacherAttendance.objects.select_related("teacher")


class TeacherAttendanceSheetView(APIView):
    """GET ?date=YYYY-MM-DD — every active teacher with that day's mark (null = not marked yet)."""

    permission_classes = [IsSuperAdmin]

    def get(self, request):
        import datetime

        from django.utils import timezone

        raw = request.query_params.get("date")
        try:
            day = datetime.datetime.strptime(raw, "%Y-%m-%d").date() if raw else timezone.localdate()
        except ValueError:
            raise ValidationError({"date": "Use the format YYYY-MM-DD."})
        marks = dict(TeacherAttendance.objects.filter(date=day).values_list("teacher_id", "status"))
        teachers = User.objects.filter(role=Role.TEACHER, is_active_account=True).select_related("teacher_profile").order_by("full_name")
        rows = []
        for t in teachers:
            profile = getattr(t, "teacher_profile", None)
            rows.append({"teacher": str(t.id), "full_name": t.full_name, "department": getattr(profile, "department", "") or "", "status": marks.get(t.id)})
        return Response({"date": str(day), "teachers": rows})


class BulkTeacherAttendanceView(APIView):
    permission_classes = [IsSuperAdmin]

    @transaction.atomic
    def post(self, request):
        ser = BulkTeacherAttendanceSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        date = ser.validated_data["date"]
        saved = 0
        for rec in ser.validated_data["records"]:
            TeacherAttendance.objects.update_or_create(
                teacher=rec["teacher"], date=date,
                defaults={"status": rec["status"], "marked_by": request.user},
            )
            saved += 1
        return Response({"saved": saved, "date": str(date)}, status=status.HTTP_200_OK)


# --- Results: identical scoping pattern to Attendance. ---

class ResultListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = ResultSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_super_admin or user.is_teacher:
            qs = Result.objects.select_related("student__user", "subject").all()
            student_id = self.request.query_params.get("student")
            if student_id:
                qs = qs.filter(student_id=student_id)
            for param in ("subject", "session"):
                value = self.request.query_params.get(param)
                if value:
                    qs = qs.filter(**{f"{param}_id": value})
            if self.request.query_params.get("term"):
                qs = qs.filter(term=self.request.query_params["term"])
            return qs
        return Result.objects.filter(student__user=user).select_related("subject")

    def create(self, request, *args, **kwargs):
        if request.user.is_student:
            raise PermissionDenied("Students cannot record results.")
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        if self.request.user.is_student:
            raise PermissionDenied("Students cannot record results.")
        serializer.save(recorded_by=self.request.user)


class ResultDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrTeacher]
    serializer_class = ResultSerializer
    queryset = Result.objects.all()


# --- Marksheets: same scoping; write is Super-Admin-only (a generated/uploaded document). ---

class MarksheetListView(generics.ListAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = MarksheetSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_super_admin or user.is_teacher:
            return Marksheet.objects.select_related("student__user").all()
        return Marksheet.objects.filter(student__user=user)


class MarksheetCreateView(generics.CreateAPIView):
    permission_classes = [IsSuperAdmin]
    serializer_class = MarksheetSerializer
    queryset = Marksheet.objects.all()


class MarksheetDetailView(generics.RetrieveUpdateDestroyAPIView):
    """
    Retrieve is scoped the same as list; a student fetching another
    student's marksheet by ID must 404, not 200. DELETE is blocked for
    students explicitly — IsAuthenticatedActiveUser alone would let a
    student DELETE their own row, which is wrong for an official record.
    """

    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = MarksheetSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_super_admin or user.is_teacher:
            return Marksheet.objects.all()
        return Marksheet.objects.filter(student__user=user)

    def perform_destroy(self, instance):
        if not (self.request.user.is_super_admin or self.request.user.is_teacher):
            raise PermissionDenied("You cannot delete a marksheet.")
        instance.delete()

    def perform_update(self, serializer):
        # Marksheets are official documents: only the Super Admin may replace/re-assign one.
        if not self.request.user.is_super_admin:
            raise PermissionDenied("Only the Super Admin can edit a marksheet.")
        serializer.save()


# --- Bulk entry (class-wide attendance / marks in one request) -----------------
# Staff-only. The students in a payload are checked to exist; marks are checked
# against full marks. All-or-nothing inside one transaction.

class BulkAttendanceView(APIView):
    permission_classes = [IsSuperAdminOrTeacher]

    @transaction.atomic
    def post(self, request):
        ser = BulkAttendanceSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        date = ser.validated_data["date"]
        saved = 0
        for rec in ser.validated_data["records"]:
            Attendance.objects.update_or_create(
                student=rec["student"], date=date,
                defaults={"status": rec["status"], "marked_by": request.user},
            )
            saved += 1
        return Response({"saved": saved, "date": str(date)}, status=status.HTTP_200_OK)


class BulkResultView(APIView):
    permission_classes = [IsSuperAdminOrTeacher]

    @transaction.atomic
    def post(self, request):
        ser = BulkResultSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        saved = 0
        for rec in d["records"]:
            Result.objects.update_or_create(
                student=rec["student"], subject=d["subject"], session=d["session"], term=d["term"],
                defaults={"marks_obtained": rec["marks_obtained"], "full_marks": d["full_marks"], "recorded_by": request.user},
            )
            saved += 1
        return Response({"saved": saved}, status=status.HTTP_200_OK)


# --- Timetable -------------------------------------------------------------
# Everyone signed in can READ what concerns them; only the Super Admin edits.

def _own_class_id(user):
    profile = StudentProfile.objects.filter(user=user).only("school_class_id").first()
    return profile.school_class_id if profile else None


def _own_class_ids(user) -> set:
    """Every class this student has been in (current and earlier years) — all of them stay readable."""
    from .enrollment import class_ids_for

    profile = StudentProfile.objects.filter(user=user).only("school_class_id").first()
    return {str(i) for i in class_ids_for(profile)} if profile else set()


def _student_class_scope(request):
    """The class a student is looking at: ?school_class=<id> if it is one of THEIR classes, otherwise the current one."""
    wanted = request.query_params.get("school_class")
    if wanted and str(wanted) in _own_class_ids(request.user):
        return wanted
    return _own_class_id(request.user)


class TimetableListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = TimetableEntrySerializer

    def get_queryset(self):
        user = self.request.user
        qs = TimetableEntry.objects.select_related("subject", "teacher", "school_class")
        if user.is_student:  # hard-scoped to the student's own classes (current by default; earlier years on request)
            return qs.filter(school_class_id=_student_class_scope(self.request))
        q = self.request.query_params
        if q.get("school_class"):
            qs = qs.filter(school_class_id=q["school_class"])
        if q.get("mine") == "1" and user.is_teacher:
            qs = qs.filter(teacher=user)
        if q.get("weekday") not in (None, ""):
            qs = qs.filter(weekday=q["weekday"])
        return qs


class TimetableDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsSuperAdminOrReadOnly]
    serializer_class = TimetableEntrySerializer

    def get_queryset(self):
        user = self.request.user
        qs = TimetableEntry.objects.select_related("subject", "teacher")
        return qs.filter(school_class_id__in=_own_class_ids(user)) if user.is_student else qs


# --- Homework --------------------------------------------------------------

class HomeworkListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = HomeworkSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Homework.objects.select_related("subject", "school_class", "created_by")
        if user.is_student:
            qs = qs.filter(school_class_id=_student_class_scope(self.request))
        elif self.request.query_params.get("school_class"):
            qs = qs.filter(school_class_id=self.request.query_params["school_class"])
        if self.request.query_params.get("upcoming") == "1":
            from django.utils import timezone

            qs = qs.filter(due_date__gte=timezone.localdate())
        return qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        user = self.request.user
        if user.is_authenticated and user.is_student:
            ctx["mine"] = {c.homework_id: c for c in HomeworkCompletion.objects.filter(student__user=user)}
        return ctx

    def create(self, request, *args, **kwargs):
        if request.user.is_student:
            raise PermissionDenied("Students cannot set homework.")
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class HomeworkDetailView(generics.RetrieveUpdateDestroyAPIView):
    """Staff can change/delete homework they set (Super Admin: any). Students can only read their class's."""

    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = HomeworkSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Homework.objects.select_related("subject", "school_class", "created_by")
        if user.is_student:
            return qs.filter(school_class_id__in=_own_class_ids(user))
        if user.is_teacher and self.request.method not in ("GET", "HEAD", "OPTIONS"):
            return qs.filter(created_by=user)
        return qs

    def check_permissions(self, request):
        super().check_permissions(request)
        if request.user.is_student and request.method not in ("GET", "HEAD", "OPTIONS"):
            raise PermissionDenied("Students cannot change homework.")


class HomeworkDoneView(APIView):
    """POST /academics/homework/<id>/done/ {done: true|false} — a student ticks or unticks their own item."""

    permission_classes = [IsAuthenticatedActiveUser]

    def post(self, request, pk):
        if not request.user.is_student:
            raise PermissionDenied("Only students tick homework as done.")
        profile = StudentProfile.objects.filter(user=request.user).first()
        hw = Homework.objects.filter(pk=pk, school_class_id=profile.school_class_id if profile else None).first()
        if hw is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        done = bool(request.data.get("done", True))
        phase = hw.phase()
        if phase == "closed":
            raise ValidationError({"detail": f"The end date for this homework was {hw.due_date:%d %b %Y}. It can no longer be changed."})
        if phase == "upcoming":
            raise ValidationError({"detail": f"This homework opens on {hw.opens_on:%d %b %Y}."})
        if done:
            row, _ = HomeworkCompletion.objects.get_or_create(homework=hw, student=profile)
        else:
            if HomeworkCompletion.objects.filter(homework=hw, student=profile, approved_at__isnull=False).exists():
                raise ValidationError({"detail": "Your teacher has already approved this homework (100 %). It is final."})
            HomeworkCompletion.objects.filter(homework=hw, student=profile).delete()
            row = None
        return Response({"id": str(hw.id), "done": done, "status": row.status if row else "none", "progress": row.progress if row else 0})


class HomeworkCompletionsView(APIView):
    """GET /academics/homework/<id>/completions/ — staff see, per student in the class, who ticked it done.

    Super Admin: any homework. Teacher: only homework they set (same rule as editing it).
    """

    permission_classes = [IsSuperAdminOrTeacher]

    def get(self, request, pk):
        qs = Homework.objects.select_related("school_class")
        if request.user.is_teacher:
            qs = qs.filter(created_by=request.user)
        hw = qs.filter(pk=pk).first()
        if hw is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"homework": str(hw.id), "title": hw.title, "class_name": hw.school_class.name, "students": _review_rows(hw)})


# --- Projects ---------------------------------------------------------------

class ProjectListCreateView(generics.ListCreateAPIView):
    """Staff set projects for a class; students see the projects of their own class (current year, or an earlier one on request)."""

    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = ProjectSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Project.objects.select_related("subject", "school_class", "created_by")
        q = self.request.query_params
        if user.is_student:
            qs = qs.filter(school_class_id=_student_class_scope(self.request))
        elif q.get("school_class"):
            qs = qs.filter(school_class_id=q["school_class"])
        if q.get("term"):
            qs = qs.filter(term=q["term"])
        if q.get("subject"):
            qs = qs.filter(subject_id=q["subject"])
        if q.get("mine") == "1" and not user.is_student:
            qs = qs.filter(created_by=user)
        if q.get("upcoming") == "1":
            from django.utils import timezone

            qs = qs.filter(due_date__gte=timezone.localdate())
        return qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        user = self.request.user
        if user.is_authenticated and user.is_student:
            ctx["mine"] = {c.project_id: c for c in ProjectCompletion.objects.filter(student__user=user)}
        return ctx

    def create(self, request, *args, **kwargs):
        if request.user.is_student:
            raise PermissionDenied("Students cannot set projects.")
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class ProjectDetailView(generics.RetrieveUpdateDestroyAPIView):
    """Staff can change/delete projects they set (Super Admin: any). Students can only read their class's."""

    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = ProjectSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Project.objects.select_related("subject", "school_class", "created_by")
        if user.is_student:
            return qs.filter(school_class_id__in=_own_class_ids(user))
        if user.is_teacher and self.request.method not in ("GET", "HEAD", "OPTIONS"):
            return qs.filter(created_by=user)
        return qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        user = self.request.user
        if user.is_authenticated and user.is_student:
            ctx["mine"] = {c.project_id: c for c in ProjectCompletion.objects.filter(student__user=user)}
        return ctx

    def check_permissions(self, request):
        super().check_permissions(request)
        if request.user.is_student and request.method not in ("GET", "HEAD", "OPTIONS"):
            raise PermissionDenied("Students cannot change projects.")


class ProjectDoneView(APIView):
    """POST /academics/projects/<id>/done/ {done: true|false} — a student ticks or unticks their own project."""

    permission_classes = [IsAuthenticatedActiveUser]

    def post(self, request, pk):
        if not request.user.is_student:
            raise PermissionDenied("Only students tick projects as done.")
        profile = StudentProfile.objects.filter(user=request.user).first()
        pr = Project.objects.filter(pk=pk, school_class_id=profile.school_class_id if profile else None).first()
        if pr is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        done = bool(request.data.get("done", True))
        phase = pr.phase()
        if phase == "closed":
            raise ValidationError({"detail": f"The deadline for this project was {pr.due_date:%d %b %Y}. It can no longer be changed."})
        if phase == "upcoming":
            raise ValidationError({"detail": f"This project starts on {pr.start_date:%d %b %Y}."})
        if done:
            row, _ = ProjectCompletion.objects.get_or_create(project=pr, student=profile)
        else:
            if ProjectCompletion.objects.filter(project=pr, student=profile, approved_at__isnull=False).exists():
                raise ValidationError({"detail": "Your teacher has already approved this project (100 %). It is final."})
            ProjectCompletion.objects.filter(project=pr, student=profile).delete()
            row = None
        return Response({"id": str(pr.id), "done": done, "status": row.status if row else "none", "progress": row.progress if row else 0})


class ProjectCompletionsView(APIView):
    """GET /academics/projects/<id>/completions/ — staff see, per student in the class, who ticked it done.

    Super Admin: any project. Teacher: only projects they set (same rule as editing it).
    """

    permission_classes = [IsSuperAdminOrTeacher]

    def get(self, request, pk):
        qs = Project.objects.select_related("school_class")
        if request.user.is_teacher:
            qs = qs.filter(created_by=request.user)
        pr = qs.filter(pk=pk).first()
        if pr is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"project": str(pr.id), "title": pr.title, "class_name": pr.school_class.name, "students": _review_rows(pr)})


def _review_rows(work):
    """Every student of the work's class with the 50 % / 100 % state of their tick (for the teacher's checking list)."""
    done = {c.student_id: c for c in work.completions.select_related("approved_by")}
    students = StudentProfile.objects.filter(school_class=work.school_class).select_related("user")
    rows = []
    for sp in students:
        c = done.get(sp.user_id)
        rows.append({
            "student": str(sp.user_id),
            "full_name": sp.user.full_name,
            "roll_number": sp.roll_number,
            "done": c is not None,
            "completed_at": c.completed_at if c else None,
            "status": c.status if c else "none",
            "progress": c.progress if c else 0,
            "approved_at": c.approved_at if c else None,
            "approved_by_name": c.approved_by.full_name if c and c.approved_by else "",
        })
    return rows


REVIEW_ACTIONS = ("approve", "unapprove", "send_back")


class WorkReviewView(APIView):
    """
    POST {action, students: [id, …]} — the teacher checks the work really was handed in at school.

    approve    -> 100 %  (also works for a student who handed it in but forgot to tick)
    unapprove  -> back to 50 % (the student's tick stays)
    send_back  -> removes the student's tick (0 %), so they have to tick again

    Super Admin: any item. Teacher: only items they set (same rule as editing them).
    """

    permission_classes = [IsSuperAdminOrTeacher]
    model = None
    completion = None
    fk = ""

    def post(self, request, pk):
        qs = self.model.objects.select_related("school_class")
        if request.user.is_teacher:
            qs = qs.filter(created_by=request.user)
        work = qs.filter(pk=pk).first()
        if work is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        action = request.data.get("action")
        if action not in REVIEW_ACTIONS:
            raise ValidationError({"action": "Use approve, unapprove or send_back."})
        raw = request.data.get("students")
        if not isinstance(raw, list) or not raw or len(raw) > 500:
            raise ValidationError({"students": "Choose at least one student."})
        try:
            ids = {uuid.UUID(str(x)) for x in raw}
        except ValueError:
            raise ValidationError({"students": "Unknown student."})
        pupils = list(StudentProfile.objects.filter(school_class=work.school_class, user_id__in=ids))
        if len(pupils) != len(ids):
            raise ValidationError({"students": "Only students of this class can be checked."})
        changed = 0
        with transaction.atomic():
            for sp in pupils:
                row = self.completion.objects.filter(**{self.fk: work, "student": sp}).first()
                if action == "approve":
                    if row is None:
                        row = self.completion.objects.create(**{self.fk: work, "student": sp})
                    if row.approved_at is None:
                        row.approved_at, row.approved_by = timezone.now(), request.user
                        row.save(update_fields=["approved_at", "approved_by"])
                        changed += 1
                elif row is not None and action == "unapprove" and row.approved_at is not None:
                    row.approved_at = row.approved_by = None
                    row.save(update_fields=["approved_at", "approved_by"])
                    changed += 1
                elif row is not None and action == "send_back":
                    row.delete()
                    changed += 1
        return Response({"changed": changed, "students": _review_rows(work)})


class HomeworkReviewView(WorkReviewView):
    model, completion, fk = Homework, HomeworkCompletion, "homework"


class ProjectReviewView(WorkReviewView):
    model, completion, fk = Project, ProjectCompletion, "project"


# --- Exams -----------------------------------------------------------------

class ExamListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = ExamSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Exam.objects.select_related("subject", "school_class")
        if user.is_student:
            qs = qs.filter(school_class_id=_student_class_scope(self.request))
        elif self.request.query_params.get("school_class"):
            qs = qs.filter(school_class_id=self.request.query_params["school_class"])
        if self.request.query_params.get("upcoming") == "1":
            from django.utils import timezone

            qs = qs.filter(date__gte=timezone.localdate())
        return qs

    def create(self, request, *args, **kwargs):
        if request.user.is_student:
            raise PermissionDenied("Students cannot schedule exams.")
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class ExamDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsAuthenticatedActiveUser]
    serializer_class = ExamSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Exam.objects.select_related("subject", "school_class")
        return qs.filter(school_class_id__in=_own_class_ids(user)) if user.is_student else qs

    def check_permissions(self, request):
        super().check_permissions(request)
        if request.user.is_student and request.method not in ("GET", "HEAD", "OPTIONS"):
            raise PermissionDenied("Students cannot change exams.")


# --- Class years + year-end promotion ---------------------------------------

class MyClassYearsView(APIView):
    """A student's class years, newest first — lets timetable / homework / exams open an earlier year."""

    permission_classes = [IsAuthenticatedActiveUser]

    def get(self, request):
        profile = StudentProfile.objects.filter(user=request.user).first()
        if profile is None:
            return Response([])
        rows = list(ClassEnrollment.objects.filter(student=profile).select_related("school_class__session"))
        have = {r.school_class_id for r in rows}
        out = [
            {"id": str(r.school_class_id), "label": str(r.school_class), "session": r.school_class.session.label, "current": r.ended_on is None and not profile.is_alumni, "outcome": r.outcome}
            for r in rows
        ]
        if profile.school_class_id and profile.school_class_id not in have:
            c = profile.school_class
            out.insert(0, {"id": str(c.id), "label": str(c), "session": c.session.label, "current": True, "outcome": ""})
        out.sort(key=lambda x: x["session"], reverse=True)
        return Response(out)


class PromotionPlanView(APIView):
    """Step 1+2 of the wizard: every class of the session being closed, its students, and where the class goes next."""

    permission_classes = [IsSuperAdmin]

    def get(self, request):
        from . import promotion

        sid = request.query_params.get("from_session")
        session = AcademicSession.objects.filter(pk=sid).first() if sid else AcademicSession.objects.filter(is_current=True).first()
        if session is None:
            raise ValidationError("There is no current academic session yet. Add one under Classes & Subjects first.")
        return Response(promotion.build_plan(session))


class PromotionApplyView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request):
        from . import promotion

        batch = promotion.apply_promotion(request.user, request.data)
        return Response(_batch_json(batch), status=status.HTTP_201_CREATED)


def _batch_json(b):
    return {
        "id": str(b.id),
        "created_at": b.created_at,
        "from_session": b.from_session.label if b.from_session else "",
        "to_session": b.to_session.label if b.to_session else b.detail.get("to_session_label", ""),
        "promoted": b.promoted,
        "repeated": b.repeated,
        "passed_out": b.passed_out,
        "created_classes": len(b.detail.get("created_class_ids", [])),
        "undone": b.undone_at is not None,
        "by": b.created_by.full_name if b.created_by else "",
    }


class PromotionBatchListView(APIView):
    permission_classes = [IsSuperAdmin]

    def get(self, request):
        newest_live = PromotionBatch.objects.filter(undone_at__isnull=True).order_by("-created_at").first()
        rows = []
        for b in PromotionBatch.objects.select_related("from_session", "to_session", "created_by")[:20]:
            d = _batch_json(b)
            d["can_undo"] = bool(newest_live and b.pk == newest_live.pk)
            rows.append(d)
        return Response(rows)


class PromotionUndoView(APIView):
    permission_classes = [IsSuperAdmin]

    def post(self, request, pk):
        from . import promotion

        batch = PromotionBatch.objects.filter(pk=pk).first()
        if batch is None:
            raise ValidationError("That promotion was not found.")
        promotion.undo_promotion(batch)
        return Response({"undone": True})


# --- Ranking ----------------------------------------------------------------
# Ranks are worked out in academics/ranking.py. THIS view decides who sees what:
#   * a student sees their OWN rank (per exam and for all exams together) in any class they have been in, the class
#     average, and — unless the Super Admin turned it off — the names of the top few students (ranking_top);
#   * a Teacher or the Super Admin sees the whole class with every student's marks and who is not ranked yet;
#   * the Super Admin can hide the page from students for a session while marks are still being entered.

def _class_or_404(value):
    try:
        return SchoolClass.objects.select_related("session").filter(pk=uuid.UUID(str(value))).first()
    except (ValueError, AttributeError):
        return None


def _class_json(c):
    return {"id": str(c.id), "label": str(c), "session": c.session.label}


class RankingView(APIView):
    """GET /api/academics/ranking/?school_class=<id>&term=ALL|SEM1|SEM2|SEM3|SEM4|ANNUAL"""

    permission_classes = [IsAuthenticatedActiveUser]

    def get(self, request):
        term = (request.query_params.get("term") or RANK_ALL).upper()
        if term != RANK_ALL and term not in Result.Term.values:
            raise ValidationError({"term": "Choose ALL, SEM1, SEM2, SEM3, SEM4 or ANNUAL."})
        resp = self._student(request, term) if request.user.is_student else self._staff(request, term)
        resp["Cache-Control"] = "no-store"
        return resp

    # ── students ──
    def _student(self, request, term):
        profile = StudentProfile.objects.filter(user=request.user).select_related("school_class__session").first()
        if profile is None:
            return Response({"view": "student", "visible": True, "school_class": None})
        allowed = {str(i) for i in class_ids_for(profile)}
        wanted = request.query_params.get("school_class")
        if wanted and str(wanted) not in allowed:
            raise PermissionDenied("You can only see the ranking of a class you have been in.")
        cls = _class_or_404(wanted) if wanted else profile.school_class
        if cls is None:  # not in a class yet, or finished the last class: show the most recent class year
            last = ClassEnrollment.objects.filter(student=profile).select_related("school_class__session").order_by("-school_class__session__label").first()
            cls = last.school_class if last else None
        if cls is None:
            return Response({"view": "student", "visible": True, "school_class": None})
        session = cls.session
        base = {"view": "student", "school_class": _class_json(cls), "term": term}
        if not session.ranking_visible:
            return Response({**base, "visible": False})
        rk = ClassRanking(cls)
        sid = str(profile.pk)
        block = rk.block(term)
        top = []
        if session.ranking_top > 0:
            ranked = sorted(((r["rank"], k) for k, r in block["rows"].items() if r["complete"] and r["rank"] <= session.ranking_top))
            names = {str(p.pk): p.user.full_name for p in StudentProfile.objects.filter(pk__in=[k for _, k in ranked]).select_related("user")}
            top = [{"rank": rank, "name": names.get(k, "Student"), "percent": float(block["rows"][k]["percent"]), "is_me": k == sid} for rank, k in sorted(ranked, key=lambda x: (x[0], names.get(x[1], "")))][:60]
        return Response({
            **base,
            "visible": True,
            "terms": rk.term_options(),
            "me": rk.me(term, sid),
            "history": rk.history(sid),
            "stats": rk.stats(term),
            "ranked": block["ranked"],
            "examinees": block["examinees"],
            "provisional": block["ranked"] < block["examinees"],
            "top": top,
            "top_limit": session.ranking_top,
        })

    # ── teachers and the Super Admin ──
    def _staff(self, request, term):
        wanted = request.query_params.get("school_class")
        if not wanted:
            return Response({"view": "staff", "school_class": None})
        cls = _class_or_404(wanted)
        if cls is None:
            raise ValidationError({"school_class": "That class does not exist."})
        session = cls.session
        rk = ClassRanking(cls)
        block = rk.block(term)
        roster = {}
        for e in ClassEnrollment.objects.filter(school_class=cls).select_related("student__user"):
            roster[str(e.student_id)] = (e.student, e.roll_number or e.student.roll_number)
        for p in StudentProfile.objects.filter(school_class=cls).select_related("user"):
            roster.setdefault(str(p.pk), (p, p.roll_number))
        missing_profiles = [k for k in block["rows"] if k not in roster]
        for p in StudentProfile.objects.filter(pk__in=missing_profiles).select_related("user"):
            roster[str(p.pk)] = (p, p.roll_number)
        rows = []
        for k, (p, roll) in roster.items():
            r = block["rows"].get(k)
            row = {"student": k, "name": p.user.full_name, "username": p.user.username, "roll": roll or "", "rank": None, "percent": None, "got": None, "full": None, "subjects": 0, "status": "no_results", "missing": []}
            if r is not None:
                row.update(percent=float(r["percent"]), got=float(r["got"]), full=float(r["full"]), subjects=r["subjects"])
                if r["complete"]:
                    row.update(status="ranked", rank=r["rank"])
                else:
                    row.update(status="not_ranked", missing=rk.missing_names(term, k))
            rows.append(row)
        order = {"ranked": 0, "not_ranked": 1, "no_results": 2}
        rows.sort(key=lambda x: (order[x["status"]], x["rank"] or 0, x["name"].lower()))
        return Response({
            "view": "staff",
            "school_class": _class_json(cls),
            "session": {"id": str(session.id), "label": session.label, "ranking_visible": session.ranking_visible, "ranking_top": session.ranking_top},
            "term": term,
            "terms": rk.term_options(),
            "rows": rows,
            "stats": rk.stats(term),
            "ranked": block["ranked"],
            "examinees": block["examinees"],
            "class_size": len(rows),
            "provisional": block["ranked"] < block["examinees"],
        })
