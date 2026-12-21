from rest_framework import generics
from rest_framework.permissions import AllowAny

from accounts.permissions import IsStaffWriteOwnOrAdmin

from .models import Notice
from .serializers import NoticeSerializer, PublicNoticeSerializer


class PublicNoticeListView(generics.ListAPIView):
    """Unauthenticated read for the public website — school announcements are public content."""

    permission_classes = [AllowAny]
    serializer_class = PublicNoticeSerializer
    queryset = Notice.objects.select_related("created_by").all()


class PublicNoticeDetailView(generics.RetrieveAPIView):
    permission_classes = [AllowAny]
    serializer_class = PublicNoticeSerializer
    queryset = Notice.objects.select_related("created_by").all()


class NoticeListCreateView(generics.ListCreateAPIView):
    """Everyone signed in reads; the Super Admin and Teachers publish (a Teacher changes only their own notices)."""

    permission_classes = [IsStaffWriteOwnOrAdmin]
    serializer_class = NoticeSerializer
    queryset = Notice.objects.all()

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


class NoticeDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [IsStaffWriteOwnOrAdmin]
    serializer_class = NoticeSerializer
    queryset = Notice.objects.all()
