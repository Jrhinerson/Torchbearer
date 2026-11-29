import re
import shutil
import unicodedata

from django.conf import settings
from rest_framework.exceptions import ValidationError
from tasks.git import git

from .identity import path_key
from .models import Project
from .registry import register_project
from .services import resolve_folder


def projects_root():
    return settings.DATA_DIR / "projects"


def folder_slug(name):
    ascii_name = "".join(
        char for char in unicodedata.normalize("NFKD", name) if not unicodedata.combining(char)
    )
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")[:64].rstrip("-")
    if re.fullmatch(r"con|prn|aux|nul|(?:com|lpt)[0-9]", slug):
        slug = f"project-{slug}"
    return slug or "project"


def owned_folder(path, identity):
    try:
        current = path.lstat()
        return (
            not path.is_symlink()
            and not path.is_junction()
            and (current.st_dev, current.st_ino) == (identity.st_dev, identity.st_ino)
        )
    except OSError:
        return False


def create_managed_project(name, parent=None):
    if any(unicodedata.category(char) == "Cc" for char in name):
        raise ValidationError({"name": ["Use a name on one line without control characters."]})
    if not shutil.which("git"):
        raise ValidationError({"path": ["Install Git before creating a project."]})
    root = resolve_folder(parent) if parent else projects_root()
    slug = folder_slug(name)
    try:
        root.mkdir(parents=True, exist_ok=True)
        root = root.resolve(strict=True)
        for attempt in range(1, 101):
            folder = root / (slug if attempt == 1 else f"{slug}-{attempt}")
            if Project.objects.filter(path_key=path_key(folder)).exists():
                continue
            try:
                folder.mkdir()
                identity = folder.lstat()
                break
            except FileExistsError:
                continue
        else:
            raise ValidationError({"path": ["Choose another project name or parent folder."]})
    except OSError:
        raise ValidationError({"path": ["Could not create a project in this folder."]}) from None

    # Use generated files only. Git's configured identity and default branch still apply.
    git_options = ("-c", f"core.hooksPath={settings.DATA_DIR / 'disabled-hooks'}")
    warning = ""
    try:
        try:
            branch = git(folder, "config", "--get", "init.defaultBranch", timeout=3)
        except ValueError:
            branch = "main"
        git(folder, *git_options, "init", f"--initial-branch={branch or 'main'}", timeout=10)
        (folder / "README.md").write_text(f"# {name}\n", encoding="utf-8")
        assets = folder / "assets"
        assets.mkdir()
        color = f"#{(int.from_bytes(name.encode(), 'little') ^ 0x28704E) & 0xFFFFFF:06x}"
        (assets / "icon.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
            f'<rect width="64" height="64" rx="12" fill="{color}"/>'
            '<path fill="white" d="M16 22h12l5 5h15v19H16z"/></svg>\n',
            encoding="utf-8",
        )
        git(
            folder,
            *git_options,
            "-c",
            "core.safecrlf=false",
            "add",
            "-f",
            "--",
            "README.md",
            "assets/icon.svg",
            timeout=10,
        )
        try:
            git(
                folder,
                *git_options,
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-m",
                "Initial commit",
                timeout=30,
            )
        except ValueError:
            warning = (
                "Created without a first commit. Check Git user.name and user.email, "
                "then make the first commit to enable agent work."
            )
        project, _ = register_project(folder, name)
        return project, warning
    except Exception as error:
        if (
            owned_folder(folder, identity)
            and not Project.objects.filter(path_key=path_key(folder)).exists()
        ):
            shutil.rmtree(folder, ignore_errors=True)
        if isinstance(error, (OSError, ValueError)):
            raise ValidationError({"path": ["Could not initialize the project folder."]}) from None
        raise
