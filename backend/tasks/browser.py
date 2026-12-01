"""Keep Playwright and task preview sessions on one thread in the local Django process."""

import atexit
import base64
from concurrent.futures import Future
from dataclasses import dataclass
from queue import Empty, Full, Queue
from threading import Lock, Thread
from time import monotonic
from uuid import uuid4

from playwright.sync_api import Browser, CDPSession, Error, Page, Playwright, sync_playwright

from .browser_proxy import PreviewProxy, preview_scope

WIDTH, HEIGHT = 1100, 700
MIN_VIEWPORT, MAX_WIDTH, MAX_HEIGHT = 160, 3840, 2160
IDLE_SECONDS = 10 * 60
MAX_SESSIONS = 4
BROWSER_TIMEOUT = 5000

PICK_TARGET = """({kind, x, y, right, bottom}) => {
    const page = { kind, url: location.href, title: document.title.slice(0, 120) };
    const scroll = [Math.round(scrollX), Math.round(scrollY)];
    if (kind === 'region') {
        return { ...page, scroll, rect: {x, y, width: right - x, height: bottom - y} };
    }
    const element = document.elementFromPoint(x, y);
    if (!element) return null;
    const segments = [];
    let selector = null;
    for (let node = element; node; node = node.parentElement) {
        const anchors = [
            node.id && '#' + CSS.escape(node.id),
            node.hasAttribute('data-testid') &&
                '[data-testid="' + CSS.escape(node.getAttribute('data-testid')) + '"]',
        ];
        const unique = anchors.find(anchor =>
            anchor && document.querySelectorAll(anchor).length === 1);
        if (unique) {
            segments.unshift(unique);
            const anchored = segments.join(' > ');
            if (anchored.length <= 300) selector = anchored;
            break;
        }
        const siblings = [...(node.parentElement?.children ?? [])]
            .filter(sibling => sibling.localName === node.localName);
        const tag = CSS.escape(node.localName);
        const position = siblings.indexOf(node) + 1;
        segments.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${position})` : tag);
        const candidate = segments.join(' > ');
        if (candidate.length > 300) break;
        if (!selector && document.querySelectorAll(candidate).length === 1) selector = candidate;
    }
    const bounds = element.getBoundingClientRect();
    const left = Math.max(0, Math.floor(bounds.left));
    const top = Math.max(0, Math.floor(bounds.top));
    const label = element.getAttribute('aria-label') || element.getAttribute('alt') ||
        element.innerText?.trim() || element.getAttribute('title') || element.localName;
    return {
        ...page,
        scroll,
        label: label.slice(0, 240).replace(/\\s+/g, ' ').trim(),
        ...(selector && selector.length <= 300 ? {selector} : {}),
        rect: {
            x: left,
            y: top,
            width: Math.min(innerWidth, Math.ceil(bounds.right)) - left,
            height: Math.min(innerHeight, Math.ceil(bounds.bottom)) - top,
        },
    };
}"""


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
    proxy: PreviewProxy
    browser: Browser
    page: Page
    protocol: CDPSession
    touched: float
    version: int = 0

    def advance(self):
        self.version += 1

    def close(self):
        close_browser(self.browser, self.proxy)

    def navigate(self, url):
        if preview_scope(url) != self.proxy.scope:
            raise PreviewError("Open a separate browser session for this address.")
        try:
            response = self.page.goto(url, wait_until="domcontentloaded")
        except Error as error:
            if "ERR_TUNNEL_CONNECTION_FAILED" in str(error):
                raise PreviewError(
                    "Could not reach a public HTTPS site at this address."
                ) from error
            raise
        if response:
            failure = response.headers.get("x-torchbearer-preview-error")
            if failure == "blocked":
                raise PreviewError(
                    "This destination is outside the current browser session's scope."
                )
            if failure == "unreachable":
                raise PreviewError("Could not reach this address. Check that the site is running.")

    def frame(self):
        version = self.version
        url = self.page.url
        size = self.page.viewport_size
        title, scroll = self.page.evaluate(
            "[document.title.slice(0, 120), [Math.round(scrollX), Math.round(scrollY)]]"
        )
        history = self.protocol.send("Page.getNavigationHistory")
        index = history["currentIndex"]
        entries = history["entries"]
        image = self.page.screenshot(type="jpeg", quality=72, scale="css")
        return {
            "image": base64.b64encode(image).decode("ascii"),
            "url": url,
            "title": title,
            "can_go_back": index > 0 and entries[index - 1]["url"] != "about:blank",
            "can_go_forward": index < len(entries) - 1,
            "version": version,
            **size,
            "scroll": scroll,
        }

    def pick(self, data):
        version = data["version"]
        if version != self.version:
            raise PreviewError("The browser view changed. Select the target again.", 409)
        self.check_point(data)
        target = self.page.evaluate(PICK_TARGET, data)
        if target is None:
            raise PreviewError("No page element was found at that point.")
        if version != self.version or target["scroll"] != [data["scroll_x"], data["scroll_y"]]:
            raise PreviewError("The browser view changed. Select the target again.", 409)
        try:
            allowed = preview_scope(target["url"]) == self.proxy.scope
        except ValueError:
            allowed = False
        if not allowed:
            raise PreviewError("Return to a page within this browser session to annotate it.")
        return target

    def check_point(self, data):
        size = self.page.viewport_size
        if (
            data.get("right", data["x"] + 1) > size["width"]
            or data.get("bottom", data["y"] + 1) > size["height"]
        ):
            raise PreviewError("The selected point is outside the browser viewport.", 409)

    def perform(self, action, data):
        page = self.page
        if "x" in data:
            self.check_point(data)
        if action == "resize" and page.viewport_size == data:
            return
        if action == "move":
            page.mouse.move(data["x"], data["y"])
            return
        self.advance()
        match action:
            case "resize":
                page.set_viewport_size(data)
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
        scope = preview_scope(url)
        if len(self.sessions) >= MAX_SESSIONS:
            raise PreviewError("Close another task browser before opening a new session.", 409)
        if self.playwright is None:
            self.playwright = sync_playwright().start()
        proxy = PreviewProxy(scope)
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
            protocol = context.new_cdp_session(page)
            session = Session(task_id, proxy, browser, page, protocol, monotonic())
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

    def pick(self, task_id, session_id, data):
        return self.get(task_id, session_id).pick(data)

    def close(self, task_id, session_id):
        session = self.get(task_id, session_id)
        del self.sessions[session_id]
        session.close()


HOST = PreviewHost()
