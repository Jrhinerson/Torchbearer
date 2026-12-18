from django.urls import path

from .browser_views import BrowserOpenView, BrowserPickView, BrowserSessionView
from .github_checks import GitHubPullRequestView
from .github_drafts import GitHubDraftView
from .github_imports import IssueImportView
from .github_publication import GitHubPublicationView
from .github_updates import GitHubIssueReviewView, GitHubUpdatesView
from .views import (
    CancelRunView,
    ConversationAttachmentsView,
    ConversationAttachmentView,
    ConversationEventsView,
    ConversationInputsView,
    ConversationInputView,
    ConversationRequestsView,
    ConversationRequestView,
    TaskActionView,
    TaskDeleteView,
    TaskFlowView,
    TaskListCreateView,
    TaskRunsView,
    WorkspaceView,
)

urlpatterns = [
    path("", TaskListCreateView.as_view(), name="task-list"),
    path("github-import/", IssueImportView.as_view(), name="task-github-import"),
    path("github-updates/", GitHubUpdatesView.as_view(), name="task-github-updates"),
    path("<uuid:pk>/github-review/", GitHubIssueReviewView.as_view(), name="task-github-review"),
    path("<uuid:pk>/github-draft/", GitHubDraftView.as_view(), name="task-github-draft"),
    path("<uuid:pk>/github-publish/", GitHubPublicationView.as_view(), name="task-github-publish"),
    path("<uuid:pk>/github-pull/", GitHubPullRequestView.as_view(), name="task-github-pull"),
    path("<uuid:pk>/", TaskDeleteView.as_view(), name="task-detail"),
    path("<uuid:pk>/actions/", TaskActionView.as_view(), name="task-action"),
    path("<uuid:pk>/runs/", TaskRunsView.as_view(), name="task-runs"),
    path("<uuid:pk>/flow/", TaskFlowView.as_view(), name="task-flow"),
    path("<uuid:pk>/events/", ConversationEventsView.as_view(), name="task-events"),
    path("<uuid:pk>/inputs/", ConversationInputsView.as_view(), name="task-inputs"),
    path("<uuid:pk>/inputs/<uuid:input_id>/", ConversationInputView.as_view(), name="task-input"),
    path("<uuid:pk>/requests/", ConversationRequestsView.as_view(), name="task-requests"),
    path("<uuid:pk>/attachments/", ConversationAttachmentsView.as_view(), name="task-attachments"),
    path(
        "<uuid:pk>/attachments/<uuid:attachment_id>/",
        ConversationAttachmentView.as_view(),
        name="task-attachment",
    ),
    path(
        "<uuid:pk>/requests/<uuid:request_id>/",
        ConversationRequestView.as_view(),
        name="task-request",
    ),
    path("<uuid:pk>/workspace/", WorkspaceView.as_view(), name="task-workspace"),
    path("<uuid:pk>/browser/", BrowserOpenView.as_view(), name="task-browser"),
    path("<uuid:pk>/browser/<slug:session>/", BrowserSessionView.as_view(), name="browser-session"),
    path("<uuid:pk>/browser/<slug:session>/pick/", BrowserPickView.as_view(), name="browser-pick"),
    path("<uuid:pk>/runs/<uuid:run_id>/cancel/", CancelRunView.as_view(), name="cancel-run"),
]
