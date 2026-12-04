import sys

import pytest

from . import browser
from .processes import ProcessTree


def test_preview_deadline_terminates_transport_and_allows_reopen(monkeypatch):
    processes = []

    def start_transport(_command, cwd, env):
        source = (
            "import sys, time; sys.stdin.readline(); time.sleep(60)"
            if not processes
            else (
                "import sys; sys.stdin.readline(); "
                'print(\'{"result": {"session": "new"}}\', flush=True)'
            )
        )
        tree = ProcessTree([sys.executable, "-c", source], cwd, env)
        processes.append(tree.process)
        return tree

    monkeypatch.setattr(browser, "ProcessTree", start_transport)
    monkeypatch.setattr(browser, "PREVIEW_DEADLINE", 0.25)
    host = browser.PreviewHost()
    try:
        with pytest.raises(browser.PreviewError, match="timed out") as failure:
            host.call("open", "task", "https://example.com/")
        assert failure.value.status == 504
        assert processes[0].poll() is not None

        with pytest.raises(browser.PreviewError, match="has closed"):
            host.call("frame", "task", "old")

        monkeypatch.setattr(browser, "PREVIEW_DEADLINE", 5)
        assert host.call("open", "task", "https://example.com/") == {"session": "new"}
    finally:
        host.shutdown()
