from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import github_projects, issues
from .api import LOGIN_PATTERN
from .connection import github
from .health import connection_health
from .repositories import repository_page


class ConnectSerializer(serializers.Serializer):
    login = serializers.RegexField(LOGIN_PATTERN, max_length=39)


@method_decorator(csrf_protect, name="dispatch")
class GitHubView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"
        return response

    def get(self, request):
        return Response(github.status())

    def delete(self, request):
        return Response(github.disconnect())


class GitHubConnectView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = ConnectSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(github.connect(serializer.validated_data["login"]))


class GitHubScanView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.scan())


class GitHubAutoConnectView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.auto_connect())


class GitHubVerifyView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.verify())


class GitHubHealthView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.repository_query(connection_health))


class GitHubBrowseSerializer(serializers.Serializer):
    page = serializers.IntegerField(default=1, min_value=1, max_value=2**31 - 1)
    repository = serializers.RegexField(issues.REPOSITORY_PATTERN, required=False, max_length=140)
    state = serializers.ChoiceField(choices=["open", "closed"], default="open")
    query = serializers.CharField(max_length=160, allow_blank=True, default="")
    label = serializers.CharField(max_length=100, allow_blank=True, default="")
    assigned = serializers.BooleanField(default=False)


class GitHubBrowseView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = GitHubBrowseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        page = data["page"]
        if repository := data.get("repository"):
            result = github.repository_query(
                lambda client, token, connection: issues.repository_issues(
                    client,
                    token,
                    repository,
                    data["state"],
                    page,
                    query=data["query"],
                    label=data["label"],
                    assignee=connection.login if data["assigned"] else "",
                )
            )
        else:
            items, has_next = github.read(
                lambda client, token: repository_page(client, token, page)
            )
            result = {"items": [{"name": item["name"]} for item in items], "has_next": has_next}
        return Response(result)


class GitHubIssueLookupView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        url = serializers.CharField(max_length=2048).run_validation(request.data.get("url"))
        source = issues.parse_issue_url(url)
        if source is None:
            raise serializers.ValidationError({"url": "Paste a github.com issue URL."})
        return Response(
            github.read(lambda client, token: issues.read_issue(client, token, *source))
        )


class GitHubProjectOwnersView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.repository_query(github_projects.project_owners))


class GitHubProjectsSerializer(serializers.Serializer):
    owner = serializers.RegexField(LOGIN_PATTERN, max_length=39)
    cursor = serializers.CharField(max_length=4096, allow_blank=True, default="")


class GitHubProjectsView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = GitHubProjectsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            github.repository_query(
                lambda client, token, connection: github_projects.list_projects(
                    client, token, connection, **serializer.validated_data
                )
            )
        )


class GitHubProjectIssuesSerializer(serializers.Serializer):
    project = serializers.RegexField(r"\A[A-Za-z0-9_+=/-]{1,255}\Z", max_length=255)
    repository = serializers.RegexField(
        issues.REPOSITORY_PATTERN, max_length=140, allow_blank=True, default=""
    )
    state = serializers.ChoiceField(choices=["open", "closed"], default="open")
    cursor = serializers.CharField(max_length=4096, allow_blank=True, default="")


class GitHubProjectIssuesView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = GitHubProjectIssuesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            github.repository_query(
                lambda client, token, connection: github_projects.project_issues(
                    client, token, connection, **serializer.validated_data
                )
            )
        )
