"""Stage the native Torchbearer runtime for electron-builder."""

import hashlib
import os
import platform
import shutil
import sys
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote
from urllib.request import urlopen

from common import ROOT, require_tools, run, timed_phase

RELEASE = "20261124"
PYTHON_VERSION = "3.14.10"
RUNTIMES = {
    ("win32", "amd64"): (
        "x86_64-pc-windows-msvc",
        "72d45d2d16c509293999550c684003b0411ab9ec6e473675d1df2af5be050790",
    ),
    ("darwin", "arm64"): (
        "aarch64-apple-darwin",
        "81fca81fcc8a715288fd12286b66bbdaaf4a0db6818bc91826ddbcffae2ac2cf",
    ),
    ("darwin", "x86_64"): (
        "x86_64-apple-darwin",
        "8198777467d9d3900417dc1cfd9d512956deaebabe293d08aea5cfa5c70d6957",
    ),
}
DESKTOP = ROOT / "desktop"


def install_python(stage, target, digest):
    filename = f"cpython-{PYTHON_VERSION}+{RELEASE}-{target}-install_only_stripped.tar.gz"
    url = (
        f"https://github.com/astral-sh/python-build-standalone/releases/download/"
        f"{RELEASE}/{quote(filename)}"
    )
    with TemporaryDirectory(prefix="torchbearer-python-") as directory:
        archive = Path(directory) / filename
        print(f"Downloading {filename}", flush=True)
        with timed_phase("Runtime download"):
            with urlopen(url, timeout=90) as source, archive.open("wb") as destination:
                shutil.copyfileobj(source, destination)
        with timed_phase("Runtime checksum"), archive.open("rb") as contents:
            if hashlib.file_digest(contents, "sha256").hexdigest() != digest:
                raise RuntimeError("The bundled Python archive did not match its checksum.")
        with timed_phase("Runtime extraction"), tarfile.open(archive) as contents:
            contents.extractall(stage, filter="data")


def main():
    _, npm = require_tools()
    runtime = RUNTIMES.get((sys.platform, platform.machine().lower()))
    if not runtime:
        raise SystemExit("Build on x64 Windows, Apple Silicon macOS, or Intel macOS.")
    if not (DESKTOP / "node_modules/electron/package.json").is_file():
        raise SystemExit("Install desktop dependencies with npm ci --prefix desktop.")
    run([npm, "--prefix", "frontend", "run", "build"])
    output = DESKTOP / "dist"
    output.mkdir(exist_ok=True)
    if output.resolve() != output:
        raise RuntimeError("The desktop output directory must be inside this worktree.")
    with TemporaryDirectory(prefix="runtime-", dir=output) as directory:
        stage = Path(directory)
        install_python(stage, *runtime)
        python = stage / ("python/python.exe" if sys.platform == "win32" else "python/bin/python3")
        run([str(python), "-m", "pip", "install", "--no-compile", "-r", "backend/requirements.txt"])
        run(
            [str(python), "-m", "playwright", "install", "chromium", "--only-shell"],
            env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": str(stage / "browsers")},
        )
        shutil.copytree(
            ROOT / "backend",
            stage / "backend",
            ignore=shutil.ignore_patterns(
                ".*", "__pycache__", "test_*.py", "conftest.py", "fixtures", "*.sqlite3*", "*.log"
            ),
        )
        shutil.copytree(ROOT / "frontend/dist", stage / "frontend")
        # Windows can deny renaming a directory containing recently used executables.
        # Keep the runtime in its staging directory until electron-builder has copied it.
        runtime_source = stage.relative_to(DESKTOP).as_posix()
        env = {"ELECTRON_BUILDER_COMPRESSION_LEVEL": "5", **os.environ}
        run(
            [
                npm,
                "--prefix",
                "desktop",
                "run",
                "package",
                "--",
                *sys.argv[1:],
                f"--config.extraResources.from={runtime_source}",
                "--config.extraResources.to=runtime",
            ],
            env=env,
        )


if __name__ == "__main__":
    main()
