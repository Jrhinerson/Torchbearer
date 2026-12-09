"""Use local Windows change notifications to reuse display-only fingerprints."""

import hashlib
import stat
import threading
import time
from functools import lru_cache
from weakref import finalize

RECHECK_AFTER = 8


def file_stamp(paths):
    """Check external Git inputs even if an editor preserves their timestamps."""
    values = []
    try:
        for path in paths:
            try:
                info = path.stat()
            except FileNotFoundError:
                values.append(None)
                continue
            if stat.S_ISDIR(info.st_mode):
                values.append((info.st_dev, info.st_ino))
            elif stat.S_ISREG(info.st_mode) and info.st_size <= 1024 * 1024:
                with path.open("rb") as source:
                    content = source.read(1024 * 1024 + 1)
                if len(content) > 1024 * 1024:
                    return None
                values.append(hashlib.sha256(content).digest())
            else:
                return None
    except OSError:
        return None
    return tuple(values)


class WorkspaceWatch:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.watches = []
        self.inputs = ()
        self.stamp = None
        self.key = None
        self.value = ""
        self.verified_at = 0

    def close(self):
        watches, self.watches = self.watches, []
        for _, _, _, release in watches:
            release()

    def reset(self, git_directories):
        from pywintypes import error
        from win32con import DRIVE_FIXED
        from win32file import FindCloseChangeNotification, FindFirstChangeNotification, GetDriveType

        self.key = None
        try:
            self.close()
            roots = (
                self.path,
                *(path for path in git_directories if not path.is_relative_to(self.path)),
            )
            for path in dict.fromkeys(roots):
                if GetDriveType(path.anchor) != DRIVE_FIXED:
                    self.close()
                    return
                info = path.stat()
                # File/directory names, attributes, size, last write, creation and security.
                handle = FindFirstChangeNotification(str(path), True, 0x15F)
                closer = finalize(self, FindCloseChangeNotification, handle)
                self.watches.append((path, (info.st_dev, info.st_ino), handle, closer))
        except OSError, error:
            self.close()

    def clean(self):
        from pywintypes import error
        from win32event import WAIT_TIMEOUT, WaitForSingleObject

        try:
            if not self.watches:
                return False
            for path, identity, handle, _ in self.watches:
                info = path.stat()
                if (info.st_dev, info.st_ino) != identity or WaitForSingleObject(
                    handle, 0
                ) != WAIT_TIMEOUT:
                    return False
            return True
        except OSError, error:
            return False

    def get(self, key):
        if time.monotonic() - self.verified_at < RECHECK_AFTER and self.matches(key):
            return self.value
        return None

    def matches(self, key):
        return self.key == key and self.stamp == file_stamp(self.inputs) and self.clean()

    def verified(self, key, value, inputs, stamp):
        if stamp is not None and stamp == file_stamp(inputs) and self.clean():
            self.key, self.value = key, value
            self.inputs, self.stamp = inputs, stamp
            self.verified_at = time.monotonic()


@lru_cache(maxsize=16)
def workspace_watch(path):
    return WorkspaceWatch(path)
