"""Keep Playwright and task preview sessions on one thread in the local Django process."""

import atexit
import base64
from concurrent.futures import Future
from dataclasses import dataclass
from queue import Empty, Full, Queue
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4

from playwright.sync_api import Browser, Error, Page, Playwright, sync_playwright

from .browser_proxy import PreviewProxy, preview_origin

WIDTH, HEIGHT = 1100, 700
IDLE_SECONDS = 10 * 60
MAX_SESSIONS = 4
BROWSER_TIMEOUT = 5000


class PreviewError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def close_browser(browser, proxy):
    try:
        browser.close()
    except Error:
        pass
    finally:
        proxy.close()


@dataclass
class Session:
    task_id: str
    origin: tuple[str, int]
    proxy: PreviewProxy
    browser: Browser
    page: Page
    touched: float
    version: int = 0

    def advance(self):
        self.version += 1

    def close(self):
        close_browser(self.browser, self.proxy)

    def navigate(self, url):
        if preview_origin(url) != self.origin:
            raise PreviewError("Open a new session to browse a different dev server.")
        response = self.page.goto(url, wait_until="domcontentloaded")
        if response and response.headers.get("x-torchbearer-preview-error") == "unreachable":
            raise PreviewError("Could not reach the selected dev server. Check that it is running.")

    def frame(self):
        image = self.page.screenshot(type="jpeg", quality=72, scale="css")
        return {
            "image": base64.b64encode(image).decode("ascii"),
            "url": self.page.url,
            "version": self.version,
            "width": WIDTH,
            "height": HEIGHT,
        }

    def perform(self, action, data):
        page = self.page
        self.advance()
        match action:
            case "navigate":
                self.navigate(data["url"])
            case "back":
                page.go_back(wait_until="domcontentloaded")
            case "forward":
                page.go_forward(wait_until="domcontentloaded")
            case "reload":
                page.reload(wait_until="domcontentloaded")
            case "click":
                page.mouse.click(data["x"], data["y"])
            case "wheel":
                page.mouse.move(data["x"], data["y"])
                page.mouse.wheel(data["dx"], data["dy"])
            case "key":
                page.keyboard.press(data["key"])
            case "text":
                page.keyboard.insert_text(data["text"])


class PreviewHost:
    def __init__(self):
        self.jobs = Queue(maxsize=32)
        self.lock = Lock()
        self.thread = None
        self.playwright: Playwright | None = None
        self.sessions: dict[str, Session] = {}

    def call(self, method, *args):
        with self.lock:
            if self.thread is None:
                self.thread = Thread(target=self.run, name="browser-preview", daemon=True)
                self.thread.start()
                atexit.register(self.shutdown)
        future = Future()
        try:
            self.jobs.put_nowait((future, method, args))
            return future.result(timeout=25)
        except TimeoutError as error:
            future.cancel()
            raise PreviewError("The browser did not respond. Try again.", 503) from error
        except Full as error:
            raise PreviewError("The browser is busy. Try again.", 503) from error

    def run(self):
        try:
            while True:
                self.expire()
                try:
                    job = self.jobs.get(timeout=15)
                except Empty:
                    continue
                if job is None:
                    break
                future, method, args = job
                if future.set_running_or_notify_cancel():
                    try:
                        future.set_result(method(*args))
                    except Exception as error:
                        future.set_exception(error)
        finally:
            for session in self.sessions.values():
                session.close()
            if self.playwright:
                self.playwright.stop()

    def shutdown(self):
        try:
            self.jobs.put(None, timeout=1)
        except Full:
            return
        self.thread.join(timeout=2)

    def expire(self):
        cutoff = monotonic() - IDLE_SECONDS
        for session_id, session in list(self.sessions.items()):
            if session.touched < cutoff or not session.browser.is_connected():
                del self.sessions[session_id]
                session.close()

    def open(self, task_id, url):
        origin = preview_origin(url)
        if len(self.sessions) >= MAX_SESSIONS:
            raise PreviewError("Close another task browser before opening a new session.", 409)
        if self.playwright is None:
            self.playwright = sync_playwright().start()
        proxy = PreviewProxy(origin)
        try:
            browser = self.playwright.chromium.launch(
                timeout=10000,
                chromium_sandbox=True,
                proxy={"server": proxy.url, "bypass": "<-loopback>"},
                args=[
                    "--disable-quic",
                    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                ],
            )
        except Error as error:
            proxy.close()
            raise PreviewError(
                "Could not start Chromium. Run python scripts/setup.py."
                " On Linux, also check Chromium's system dependencies.",
                503,
            ) from error
        try:
            context = browser.new_context(
                viewport={"width": WIDTH, "height": HEIGHT},
                accept_downloads=False,
                service_workers="block",
            )
            context.route_web_socket("**/*", lambda socket: socket.close())
            page = context.new_page()
            context.on("page", lambda popup: popup.close())
            page.set_default_timeout(BROWSER_TIMEOUT)
            session = Session(task_id, origin, proxy, browser, page, monotonic())
            page.on("framenavigated", lambda frame: session.advance())
            session.navigate(url)
            frame = session.frame()
        except Exception:
            close_browser(browser, proxy)
            raise
        session_id = uuid4().hex
        self.sessions[session_id] = session
        return {"session": session_id, **frame}

    def get(self, task_id, session_id):
        session = self.sessions.get(session_id)
        if session is None or session.task_id != task_id:
            raise PreviewError("This browser session has closed. Open the address again.", 404)
        session.touched = monotonic()
        return session

    def frame(self, task_id, session_id):
        return self.get(task_id, session_id).frame()

    def action(self, task_id, session_id, action, data):
        self.get(task_id, session_id).perform(action, data)

    def close(self, task_id, session_id):
        session = self.get(task_id, session_id)
        del self.sessions[session_id]
        session.close()


HOST = PreviewHost()
