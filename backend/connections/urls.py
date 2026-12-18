from django.urls import path

from .views import (
    GitHubAutoConnectView,
    GitHubBrowseView,
    GitHubConnectView,
    GitHubHealthView,
    GitHubIssueLookupView,
    GitHubProjectIssuesView,
    GitHubProjectOwnersView,
    GitHubProjectsView,
    GitHubScanView,
    GitHubVerifyView,
    GitHubView,
)

urlpatterns = [
    path("github/", GitHubView.as_view(), name="github-connection"),
    path("github/connect/", GitHubConnectView.as_view(), name="github-connect"),
    path("github/scan/", GitHubScanView.as_view(), name="github-scan"),
    path("github/auto-connect/", GitHubAutoConnectView.as_view(), name="github-auto-connect"),
    path("github/verify/", GitHubVerifyView.as_view(), name="github-verify"),
    path("github/health/", GitHubHealthView.as_view(), name="github-health"),
    path("github/browse/", GitHubBrowseView.as_view(), name="github-browse"),
    path("github/issue/", GitHubIssueLookupView.as_view(), name="github-issue"),
    path("github/project-owners/", GitHubProjectOwnersView.as_view(), name="github-project-owners"),
    path("github/projects/", GitHubProjectsView.as_view(), name="github-projects"),
    path("github/project-issues/", GitHubProjectIssuesView.as_view(), name="github-project-issues"),
]
