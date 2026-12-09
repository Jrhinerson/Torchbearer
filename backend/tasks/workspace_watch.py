"""Use local Windows change notifications to reuse display-only fingerprints."""

import threading
import time
from functools import lru_cache
from weakref import finalize

RECHECK_AFTER = 8


class WorkspaceWatch:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.handle = None
        self.release = None
        self.key = None
        self.value = ""
        self.verified_at = 0

    def close(self):
        if self.release is not None:
            release, self.release, self.handle = self.release, None, None
            release()

    def reset(self):
        from pywintypes import error
        from win32con import DRIVE_FIXED
        from win32file import FindCloseChangeNotification, FindFirstChangeNotification, GetDriveType

        self.key = None
        try:
            self.close()
            if GetDriveType(self.path.anchor) == DRIVE_FIXED:
                # File/directory names, attributes, size, last write, creation and security.
                self.handle = FindFirstChangeNotification(str(self.path), True, 0x15F)
                self.release = finalize(self, FindCloseChangeNotification, self.handle)
        except error:
            self.handle = None

    def clean(self):
        from pywintypes import error
        from win32event import WAIT_TIMEOUT, WaitForSingleObject

        try:
            return self.handle is not None and WaitForSingleObject(self.handle, 0) == WAIT_TIMEOUT
        except error:
            return False

    def get(self, key):
        if self.key == key and time.monotonic() - self.verified_at < RECHECK_AFTER and self.clean():
            return self.value
        return None

    def verified(self, key, value):
        if self.clean():
            self.key, self.value = key, value
            self.verified_at = time.monotonic()


@lru_cache(maxsize=16)
def workspace_watch(path):
    return WorkspaceWatch(path)
