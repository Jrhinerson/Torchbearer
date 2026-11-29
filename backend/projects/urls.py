from django.urls import path

from .views import (
    FolderBrowseView,
    NewProjectView,
    ProjectDetailView,
    ProjectListCreateView,
    ProjectReadinessView,
)

urlpatterns = [
    path("", ProjectListCreateView.as_view(), name="project-list"),
    path("new/", NewProjectView.as_view(), name="project-new"),
    path("folders/", FolderBrowseView.as_view(), name="project-folders"),
    path("<uuid:pk>/readiness/", ProjectReadinessView.as_view(), name="project-readiness"),
    path("<uuid:pk>/", ProjectDetailView.as_view(), name="project-detail"),
]
