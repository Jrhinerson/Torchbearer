from connections.repositories import discover_repositories
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework import generics, serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from tasks.git import current_branch, local_branches

from .github import project_origin, verify_settings
from .managed import create_managed_project, projects_root
from .models import Project
from .readiness import MESSAGES, project_readiness
from .registry import ProjectConflict, change_project
from .serializers import AddProjectSerializer, ProjectSerializer, ProjectUpdateSerializer
from .services import browse_folders


@method_decorator(csrf_protect, name="dispatch")
class ProjectListCreateView(generics.ListCreateAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    serializer_class = ProjectSerializer

    def get_queryset(self):
        state = self.request.query_params.get("state", "active")
        projects = Project.objects.all()
        if state == "all":
            return projects
        if state == "archived":
            return projects.filter(removed=False, archived_at__isnull=False)
        if state == "removed":
            return projects.filter(removed=True)
        return projects.active()

    def create(self, request, *args, **kwargs):
        serializer = AddProjectSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        project = serializer.save()
        return Response(
            ProjectSerializer(project).data,
            status=status.HTTP_201_CREATED if serializer.created else status.HTTP_200_OK,
        )


@method_decorator(csrf_protect, name="dispatch")
class ProjectDetailView(generics.RetrieveUpdateDestroyAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    http_method_names = ["get", "patch", "delete", "head", "options"]
    queryset = Project.objects.all()
    serializer_class = ProjectSerializer

    def partial_update(self, request, *args, **kwargs):
        project = self.get_object()
        serializer = ProjectUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if any(key.startswith("github_") for key in data):
            if data.get("revision", project.revision) != project.revision:
                raise ProjectConflict()
            project = change_project(project.pk, **verify_settings(project, data))
        else:
            project = change_project(project.pk, **data)
        return Response(ProjectSerializer(project).data)

    def destroy(self, request, *args, **kwargs):
        project = self.get_object()
        data = ProjectUpdateSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        change_project(project.pk, removed=True, revision=data.validated_data.get("revision"))
        return Response(status=status.HTTP_204_NO_CONTENT)


@method_decorator(csrf_protect, name="dispatch")
class FolderBrowseView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    # A POST keeps local directory listings behind CSRF validation too.
    def post(self, request):
        path = (
            serializers.CharField(max_length=4096).run_validation(request.data["path"])
            if "path" in request.data
            else None
        )
        return Response(browse_folders(path))


@method_decorator(csrf_protect, name="dispatch")
class NewProjectView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        return Response({"root": str(projects_root())})

    def post(self, request):
        class Input(serializers.Serializer):
            name = serializers.CharField(max_length=200)
            parent = serializers.CharField(max_length=4096, required=False)

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        project, warning = create_managed_project(**data.validated_data)
        return Response(
            {"project": ProjectSerializer(project).data, "warning": warning}, status=201
        )


@method_decorator(csrf_protect, name="dispatch")
class GitHubRepositoryView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        class Input(serializers.Serializer):
            repository = serializers.CharField(max_length=2048, allow_blank=True, default="")
            cursor = serializers.CharField(max_length=512, allow_blank=True, default="")

        data = Input(data=request.data)
        data.is_valid(raise_exception=True)
        return Response(discover_repositories(**data.validated_data))


class ProjectReadinessView(generics.GenericAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    queryset = Project.objects.all()

    def get(self, request, *args, **kwargs):
        state = project_readiness(self.get_object())
        return Response({"state": state, "message": MESSAGES.get(state, "")})


class ProjectBranchesView(generics.GenericAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    queryset = Project.objects.active()

    def get(self, request, *args, **kwargs):
        project = self.get_object()
        if project_readiness(project) != "ready":
            return Response({"ready": False, "current_branch": None, "branches": []})
        try:
            branch = current_branch(project.path)
            branches = local_branches(project.path)
            origin = project_origin(project)
        except ValueError as error:
            raise serializers.ValidationError(
                "Could not read the project's Git branches."
            ) from error
        return Response(
            {
                "ready": True,
                "current_branch": branch if branch != "HEAD" else None,
                "branches": branches,
                **({"github_origin": origin} if origin else {}),
            }
        )
