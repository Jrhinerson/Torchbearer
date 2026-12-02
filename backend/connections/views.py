from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import issues
from .api import LOGIN_PATTERN
from .connection import github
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
