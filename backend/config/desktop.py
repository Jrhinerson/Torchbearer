"""Serve the built desktop UI and protect the private loopback service."""

from hmac import compare_digest
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404
from django.urls import re_path
from django.views.decorators.http import require_safe

from .urls import urlpatterns as api_urls


@require_safe
def frontend(request, asset="index.html"):
    root = settings.DESKTOP_FRONTEND
    path = (root / asset).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise Http404
    response = FileResponse(path.open("rb"))
    response["Cache-Control"] = (
        "no-store" if asset == "index.html" else "public, max-age=31536000, immutable"
    )
    return response


urlpatterns = [
    *api_urls,
    re_path(r"^(?:workflows/?|settings/?|tasks/[0-9a-f-]+/workspace/?)?$", frontend),
    re_path(r"^(?P<asset>assets/.+)$", frontend),
]


class DesktopApplication:
    def __init__(self, application, token):
        self.application = application
        self.token = token

    def __call__(self, environ, start_response):
        supplied = environ.pop("HTTP_X_TORCHBEARER_DESKTOP", "")
        if not compare_digest(supplied.encode("latin-1"), self.token):
            start_response("403 Forbidden", [("Content-Type", "text/plain")])
            return [b"Open Torchbearer from its desktop application."]

        def secure_response(status, headers, exc_info=None):
            headers.append(
                (
                    "Content-Security-Policy",
                    "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                    "style-src 'self' 'unsafe-inline'; "
                    "img-src 'self' data: blob: https://avatars.githubusercontent.com; "
                    "object-src 'none'; base-uri 'none'; "
                    "form-action 'self'; frame-ancestors 'none'",
                )
            )
            return start_response(status, headers, exc_info)

        return self.application(environ, secure_response)


def configure(frontend_dir):
    settings.DESKTOP_FRONTEND = Path(frontend_dir).resolve(strict=True)
    settings.ROOT_URLCONF = __name__
    settings.CSRF_TRUSTED_ORIGINS = []
