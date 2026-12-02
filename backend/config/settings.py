"""Settings for Torchbearer's local development service."""

import os
from pathlib import Path

from .github_app import GITHUB_CLIENT_ID

BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BASE_DIR.parent
DATA_DIR = Path(os.environ.get("TORCHBEARER_DATA_DIR", PROJECT_DIR / ".local")).resolve()
DATA_DIR.mkdir(parents=True, exist_ok=True)
DEMO_MODE = os.environ.get("TORCHBEARER_DEMO", "0") == "1"
if DEMO_MODE and (
    "TORCHBEARER_DATA_DIR" not in os.environ or DATA_DIR == (PROJECT_DIR / ".local").resolve()
):
    raise RuntimeError("Demo mode requires a separate TORCHBEARER_DATA_DIR.")
TORCHBEARER_RUN_TIMEOUT = max(1, int(os.environ.get("TORCHBEARER_RUN_TIMEOUT", "1800")))
TORCHBEARER_GITHUB_CLI_ENABLED = os.environ.get("TORCHBEARER_GITHUB_CLI_ENABLED", "1") == "1"
# Public publisher configuration. Device OAuth never requires an embedded app secret/private key.
TORCHBEARER_GITHUB_CLIENT_ID = os.environ.get(
    "TORCHBEARER_GITHUB_CLIENT_ID", GITHUB_CLIENT_ID
).strip()

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "torchbearer-local-development-key-only")
DEBUG = os.environ.get("DJANGO_DEBUG", "1") == "1"
ALLOWED_HOSTS = ["127.0.0.1", "localhost", "[::1]"]
FRONTEND_PORT = int(os.environ.get("TORCHBEARER_FRONTEND_PORT", "5173"))
BACKEND_PORT = int(os.environ.get("TORCHBEARER_BACKEND_PORT", "8000"))
CSRF_TRUSTED_ORIGINS = [f"http://127.0.0.1:{FRONTEND_PORT}", f"http://localhost:{FRONTEND_PORT}"]

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "rest_framework",
    "connections",
    "projects",
    "tasks",
    "workflows",
]
MIDDLEWARE = [
    "config.demo.DemoReadOnlyMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
]
ROOT_URLCONF = "config.urls"
CSRF_FAILURE_VIEW = "config.views.csrf_failure"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_DIR / "torchbearer.sqlite3",
        "OPTIONS": {"timeout": 10, "transaction_mode": "IMMEDIATE"},
    }
}
REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
}
LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
