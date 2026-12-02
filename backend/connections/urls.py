from django.urls import path

from .views import (
    GitHubBrowseView,
    GitHubConnectView,
    GitHubScanView,
    GitHubVerifyView,
    GitHubView,
)

urlpatterns = [
    path("github/", GitHubView.as_view(), name="github-connection"),
    path("github/connect/", GitHubConnectView.as_view(), name="github-connect"),
    path("github/scan/", GitHubScanView.as_view(), name="github-scan"),
    path("github/verify/", GitHubVerifyView.as_view(), name="github-verify"),
    path("github/browse/", GitHubBrowseView.as_view(), name="github-browse"),
]
