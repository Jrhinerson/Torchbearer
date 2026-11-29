from datetime import timedelta

from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .clones import cancel_clone, retry_clone, start_clone
from .models import ProjectOperation
from .serializers import ProjectSerializer


class CloneSerializer(serializers.ModelSerializer):
    stalled = serializers.SerializerMethodField()
    worker_interrupted = serializers.SerializerMethodField()

    class Meta:
        model = ProjectOperation
        fields = [
            "id",
            "project_id",
            "state",
            "attempt",
            "stage",
            "progress",
            "heartbeat",
            "error",
            "cancel_requested",
            "stalled",
            "worker_interrupted",
            "queued_at",
            "started_at",
            "finished_at",
        ]

    def get_stalled(self, operation):
        return bool(
            operation.state == ProjectOperation.State.RUNNING
            and operation.last_progress_at
            and timezone.now() - operation.last_progress_at > timedelta(seconds=20)
        )

    def get_worker_interrupted(self, operation):
        return bool(
            operation.state == ProjectOperation.State.RUNNING
            and operation.heartbeat
            and timezone.now() - operation.heartbeat > timedelta(seconds=15)
        )


class CloneRequestSerializer(serializers.Serializer):
    url = serializers.CharField(max_length=2048)
    path = serializers.CharField(max_length=4096)
    name = serializers.CharField(max_length=200, required=False)
    request_key = serializers.UUIDField()


@method_decorator(csrf_protect, name="dispatch")
class CloneListView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        operations = ProjectOperation.objects.filter(project__removed=False).order_by("-created_at")
        return Response(
            CloneSerializer(operations, many=True).data, headers={"Cache-Control": "no-store"}
        )

    def post(self, request):
        serializer = CloneRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        operation, created = start_clone(**serializer.validated_data)
        return Response(
            {
                "operation": CloneSerializer(operation).data,
                "project": ProjectSerializer(operation.project).data,
            },
            status=202 if created else 200,
        )


@method_decorator(csrf_protect, name="dispatch")
class CloneDetailView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request, pk):
        operation = get_object_or_404(ProjectOperation, pk=pk)
        return Response(CloneSerializer(operation).data, headers={"Cache-Control": "no-store"})

    def post(self, request, pk):
        class Input(serializers.Serializer):
            action = serializers.ChoiceField(choices=["cancel", "retry"])

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        get_object_or_404(ProjectOperation, pk=pk)
        action = cancel_clone if data.validated_data["action"] == "cancel" else retry_clone
        return Response(CloneSerializer(action(pk)).data)
