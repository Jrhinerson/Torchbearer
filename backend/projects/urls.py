from django.urls import path

from .clone_views import CloneDetailView, CloneListView
from .views import (
    FolderBrowseView,
    GitHubRepositoryView,
    NewProjectView,
    ProjectBranchesView,
    ProjectDetailView,
    ProjectListCreateView,
    ProjectReadinessView,
)

urlpatterns = [
    path("", ProjectListCreateView.as_view(), name="project-list"),
    path("github/", GitHubRepositoryView.as_view(), name="project-github"),
    path("clones/", CloneListView.as_view(), name="project-clones"),
    path("clones/<uuid:pk>/", CloneDetailView.as_view(), name="project-clone"),
    path("new/", NewProjectView.as_view(), name="project-new"),
    path("folders/", FolderBrowseView.as_view(), name="project-folders"),
    path("<uuid:pk>/readiness/", ProjectReadinessView.as_view(), name="project-readiness"),
    path("<uuid:pk>/branches/", ProjectBranchesView.as_view(), name="project-branches"),
    path("<uuid:pk>/", ProjectDetailView.as_view(), name="project-detail"),
]
