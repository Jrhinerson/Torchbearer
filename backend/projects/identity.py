import os
from pathlib import Path


def path_key(path):
    folder = Path(path)
    try:
        folder = folder.resolve()
    except OSError, RuntimeError, ValueError:
        pass
    return os.path.normcase(os.path.normpath(str(folder)))
