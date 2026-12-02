from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import issues
from .credentials import CredentialError
from .device import GitHubError, github
from .repositories import repository_page


class AuthorizationSerializer(serializers.Serializer):
    authorization_id = serializers.UUIDField()


@method_decorator(csrf_protect, name="dispatch")
class GitHubView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"
        return response

    def handle_exception(self, exc):
        if isinstance(exc, CredentialError):
            exc = GitHubError(str(exc))
        return super().handle_exception(exc)

    def get(self, request):
        return Response(github.status())

    def delete(self, request):
        return Response(github.disconnect())


class GitHubConnectView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.connect())


class GitHubPollView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = AuthorizationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(github.poll(serializer.validated_data["authorization_id"]))


class GitHubCancelView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = AuthorizationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(github.cancel(serializer.validated_data["authorization_id"]))


class GitHubVerifyView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        return Response(github.verify())


class GitHubBrowseSerializer(serializers.Serializer):
    page = serializers.IntegerField(default=1, min_value=1, max_value=2**31 - 1)
    repository = serializers.RegexField(issues.REPOSITORY_PATTERN, required=False, max_length=140)
    state = serializers.ChoiceField(choices=["open", "closed"], default="open")


class GitHubBrowseView(GitHubView):
    http_method_names = ["post", "options"]

    def post(self, request):
        serializer = GitHubBrowseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        page = data["page"]
        if repository := data.get("repository"):
            result = github.read(
                lambda client, token: issues.repository_issues(
                    client, token, repository, data["state"], page
                )
            )
        else:
            items, has_next = github.read(
                lambda client, token: repository_page(client, token, page)
            )
            result = {"items": [{"name": item["name"]} for item in items], "has_next": has_next}
        return Response(result)
