from django.conf import settings
from django.db import transaction
from django.db.models import F
from django.http import StreamingHttpResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator
from django.utils.http import parse_etags
from django.views import View
from django.views.decorators.csrf import csrf_protect
from rest_framework import generics
from rest_framework import serializers as fields
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .cli import agent_catalog
from .models import Repository, Task
from .routing import Approach
from .serializers import (
    ActionSerializer,
    DecisionSerializer,
    RepositorySerializer,
    RunSerializer,
    TaskSerializer,
    TaskSettingsSerializer,
)
from .worker import worker_status
from .workflow import Conflict, act, cancel, update_settings
from .workspaces import changes, fingerprint


@method_decorator(csrf_protect, name="dispatch")
class LocalView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]


class RoutingView(LocalView):
    def get(self, request):
        return Response(
            {
                **({"read_only": True} if settings.DEMO_MODE else {}),
                "agents": agent_catalog(
                    discover=request.headers.get("X-Torchbearer-Routing") != "availability"
                ),
                "approaches": [{"id": mode, "label": mode.label} for mode in Approach],
                "worker": worker_status(),
            },
            headers={"Vary": "X-Torchbearer-Routing"},
        )


class OperationsView(LocalView):
    def get(self, request):
        from .operations import overview

        return Response(overview(request.query_params))


class OperationsEventsView(View):
    def get(self, request):
        from .operations_events import stream

        raw = request.headers.get("Last-Event-ID") or request.GET.get("after", "0")
        try:
            after = max(0, min(int(raw), 2**63 - 1))
        except ValueError:
            after = 0
        return StreamingHttpResponse(
            stream(after),
            content_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )


class ActivityView(LocalView):
    def get(self, request):
        from .activity import activity

        return Response(activity(request.query_params))


class TaskFlowView(LocalView):
    def get(self, request, pk):
        from .operations import flow, flow_etag

        recent = request.headers.get("X-Torchbearer-History") == "recent"
        known_history = request.headers.get("X-Torchbearer-History-Token")
        candidates = parse_etags(request.headers.get("If-None-Match", ""))
        for _ in range(3):
            task = get_object_or_404(Task.objects.select_related("project", "github_pull"), pk=pk)
            etag = flow_etag(task)
            if recent:
                etag = '"recent-' + etag[1:]
            headers = {
                "ETag": etag,
                "Cache-Control": "no-store",
                "Vary": "X-Torchbearer-History, X-Torchbearer-History-Token",
            }
            if any(value == "*" or value.removeprefix("W/") == etag for value in candidates):
                return Response(status=304, headers=headers)
            data = flow(task, recent=recent, known_history=known_history)
            # Keep reads off SQLite's writer lock while checking for a concurrent transition.
            if Task.objects.filter(pk=pk, revision=task.revision).exists():
                return Response(data, headers=headers)
        return Response(
            {"detail": "The task is updating. Refresh the workspace in a moment."},
            status=503,
            headers={"Cache-Control": "no-store", "Retry-After": "1"},
        )


class ConversationEventsView(View):
    """Serve the browser's EventSource media type directly through Django."""

    def get(self, request, pk):
        from .conversation_events import stream

        get_object_or_404(Task.objects.only("pk"), pk=pk)
        try:
            after = max(0, min(2**63 - 1, int(request.headers.get("Last-Event-ID", "0"))))
        except ValueError:
            after = 0
        return StreamingHttpResponse(
            stream(pk, after),
            content_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )


class ConversationInputSerializer(fields.Serializer):
    id = fields.UUIDField()
    run = fields.UUIDField()
    kind = fields.ChoiceField(choices=["queue", "steer"])
    text = fields.CharField(max_length=4000)
    attachments = fields.ListField(child=fields.UUIDField(), max_length=4, required=False)


class ConversationInputsView(LocalView):
    def get(self, request, pk):
        from .conversation_inputs import inputs_for

        return Response(inputs_for(get_object_or_404(Task, pk=pk)))

    def post(self, request, pk):
        from .conversation_inputs import input_data, submit_input

        task = get_object_or_404(Task, pk=pk)
        body = ConversationInputSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        return Response(input_data(submit_input(task, **body.validated_data)), status=201)


class ConversationInputView(LocalView):
    def patch(self, request, pk, input_id):
        from .conversation_inputs import inputs_for, update_input

        task = get_object_or_404(Task, pk=pk)
        text = fields.CharField(max_length=4000).run_validation(request.data.get("text"))
        update_input(task, input_id, text)
        return Response(inputs_for(task))

    def delete(self, request, pk, input_id):
        from .conversation_inputs import inputs_for, update_input

        task = get_object_or_404(Task, pk=pk)
        update_input(task, input_id, None)
        return Response(inputs_for(task))


class ConversationRequestsView(LocalView):
    def get(self, request, pk):
        from .conversation_requests import requests_for

        return Response(requests_for(get_object_or_404(Task, pk=pk)))


class ConversationRequestView(LocalView):
    def post(self, request, pk, request_id):
        from .conversation_requests import answer_request, present

        answers = fields.DictField(child=fields.CharField(max_length=2000)).run_validation(
            request.data.get("answers")
        )
        instructions = fields.CharField(max_length=4000, allow_blank=True).run_validation(
            request.data.get("instructions", "")
        )
        return Response(
            present(
                answer_request(get_object_or_404(Task, pk=pk), request_id, answers, instructions)
            )
        )


class ConversationAttachmentsView(LocalView):
    def get(self, request, pk):
        from .conversation_attachments import metadata
        from .models import ConversationAttachment

        get_object_or_404(Task.objects.only("pk"), pk=pk)
        draft = ConversationAttachment.objects.filter(
            task_id=pk, run__isnull=True, queued_input__isnull=True
        ).defer("payload")[:20]
        return Response([metadata(item) for item in draft])

    def post(self, request, pk):
        from .conversation_attachments import add_attachment, metadata

        task = get_object_or_404(Task, pk=pk)
        name = fields.CharField(max_length=500).run_validation(request.data.get("name"))
        image = fields.CharField(max_length=440000, allow_blank=True).run_validation(
            request.data.get("image", "")
        )
        return Response(metadata(add_attachment(task, name, image)), status=201)


class ConversationAttachmentView(LocalView):
    def delete(self, request, pk, attachment_id):
        from .models import ConversationAttachment

        deleted, _ = ConversationAttachment.objects.filter(
            task_id=pk,
            pk=attachment_id,
            run__isnull=True,
            queued_input__isnull=True,
        ).delete()
        return Response(status=204 if deleted else 404)


@method_decorator(csrf_protect, name="dispatch")
class RepositoryListView(generics.ListCreateAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    queryset = Repository.objects.all()
    serializer_class = RepositorySerializer


@method_decorator(csrf_protect, name="dispatch")
class TaskListCreateView(generics.ListCreateAPIView):
    """Local task inbox. CSRF applies even when there is no authenticated user."""

    authentication_classes = []
    permission_classes = [AllowAny]
    queryset = Task.objects.select_related("project", "github_pull")
    serializer_class = TaskSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.request.query_params.get("include_archived") != "1":
            queryset = queryset.filter(archived_at__isnull=True)
        return queryset


@method_decorator(csrf_protect, name="dispatch")
class TaskDeleteView(generics.RetrieveUpdateDestroyAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    queryset = Task.objects.all()
    serializer_class = TaskSerializer

    def patch(self, request, *args, **kwargs):
        serializer = TaskSettingsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        task = update_settings(kwargs["pk"], **serializer.validated_data)
        return Response(TaskSerializer(task).data)

    @transaction.atomic
    def perform_destroy(self, instance):
        Task.objects.filter(pk=instance.pk).update(revision=F("revision") + 1)
        instance.refresh_from_db()
        if instance.status != "backlog" or instance.runs.exists():
            raise Conflict(
                "Tasks with agent history retain their workspace and history. "
                "Cancel active runs instead."
            )
        instance.delete()

    def put(self, request, *args, **kwargs):
        return Response(status=405)


class TaskActionView(LocalView):
    def post(self, request, pk):
        serializer = ActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        task = act(pk, **serializer.validated_data)
        return Response(TaskSerializer(task).data)


class TaskRunsView(LocalView):
    def get(self, request, pk):
        from .operations import HISTORY_PAGE_SIZE

        task = get_object_or_404(Task, pk=pk)
        if identifier := request.query_params.get("run"):
            selected = fields.UUIDField().run_validation(identifier)
            return Response(RunSerializer(get_object_or_404(task.runs.all(), pk=selected)).data)
        if "before" in request.query_params:
            before = fields.IntegerField(min_value=1, max_value=2**31 - 1).run_validation(
                request.query_params["before"]
            )
            runs = list(task.runs.filter(sequence__lt=before)[: HISTORY_PAGE_SIZE + 1])
            visible = runs[:HISTORY_PAGE_SIZE]
            return Response(
                {
                    "runs": RunSerializer(visible, many=True).data,
                    "older_before": visible[-1].sequence if len(runs) > len(visible) else None,
                }
            )
        return Response(
            {
                "runs": RunSerializer(task.runs.all(), many=True).data,
                "decisions": DecisionSerializer(task.decisions.all(), many=True).data,
            }
        )


class CancelRunView(LocalView):
    def post(self, request, pk, run_id):
        return Response(TaskSerializer(cancel(pk, run_id)).data)


class WorkspaceView(LocalView):
    def get(self, request, pk):
        task = get_object_or_404(Task, pk=pk)
        try:
            if settings.DEMO_MODE:
                from .demo import workspace_preview

                preview = workspace_preview(task)
                return Response(
                    {"fingerprint": preview["fingerprint"]}
                    if request.query_params.get("fingerprint") == "1"
                    else preview,
                    headers={"Cache-Control": "no-store"},
                )
            if request.query_params.get("fingerprint") == "1":
                reuse = request.query_params.get("reuse") == "1"
                return Response(
                    {"fingerprint": fingerprint(task, reuse=reuse)},
                    headers={"Cache-Control": "no-store"},
                )
            return Response(changes(task), headers={"Cache-Control": "no-store"})
        except (OSError, ValueError) as error:
            raise Conflict(str(error)) from error
