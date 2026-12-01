"""Forward a preview browser's HTTP traffic to its selected dev server."""

from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socket import create_connection
from threading import Thread
from urllib.parse import urlsplit

from django.conf import settings

HOP_HEADERS = {
    "alt-svc",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


def preview_origin(url: str) -> tuple[str, int]:
    message = "Enter an HTTP URL on localhost, 127.0.0.1, or [::1]."
    if not url or len(url) > 2048 or any(ord(char) <= 32 for char in url) or "\\" in url:
        raise ValueError(message)
    try:
        parsed = urlsplit(url)
        port = parsed.port if parsed.port is not None else 80
    except ValueError as error:
        raise ValueError(message) from error
    if (
        parsed.scheme != "http"
        or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
        or parsed.username is not None
        or not port
    ):
        raise ValueError(message)
    if port in {settings.FRONTEND_PORT, settings.BACKEND_PORT}:
        raise ValueError("Enter the port of your dev server instead of Torchbearer's port.")
    return parsed.hostname, port


def forwarded_headers(headers):
    excluded = HOP_HEADERS | {
        key.strip().lower() for key in headers.get("Connection", "").split(",")
    }
    return [(key, value) for key, value in headers.items() if key.lower() not in excluded]


class PreviewProxy(ThreadingHTTPServer):
    def __init__(self, origin: tuple[str, int]):
        self.origin = origin
        super().__init__(("127.0.0.1", 0), PreviewProxyRequest)
        self.thread = Thread(target=self.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_port}"

    def close(self):
        self.shutdown()
        self.server_close()


class PreviewProxyRequest(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, format, *args):
        pass

    def forward(self):
        try:
            if preview_origin(self.path) != self.server.origin:
                raise ValueError
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(403, "The browser can only request the selected dev server.")
            return
        if not 0 <= size <= 2 * 1024 * 1024 or self.headers.get("Transfer-Encoding"):
            self.send_error(413)
            return

        host, port = self.server.origin
        address = "127.0.0.1" if host == "localhost" else host
        upstream = HTTPConnection(address, port, timeout=5)
        url = urlsplit(self.path)
        path = url.path or "/"
        if url.query:
            path += "?" + url.query
        authority = f"[{host}]" if host == "::1" else host
        headers = {
            key: value for key, value in forwarded_headers(self.headers) if key.lower() != "host"
        }
        headers["Host"] = authority if port == 80 else f"{authority}:{port}"
        try:
            if host == "localhost":
                try:
                    upstream.connect()
                except OSError:
                    upstream.sock = create_connection(("::1", port), upstream.timeout)
            upstream.request(self.command, path, self.rfile.read(size) if size else None, headers)
            response = upstream.getresponse()
        except OSError, HTTPException, ValueError:
            upstream.close()
            self.send_response_only(502)
            self.send_header("X-Torchbearer-Preview-Error", "unreachable")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        try:
            self.send_response_only(response.status)
            for key, value in forwarded_headers(response.headers):
                self.send_header(key, value)
            self.send_header("Connection", "close")
            self.end_headers()
            while chunk := response.read1(65536):
                self.wfile.write(chunk)
        except OSError, HTTPException:
            pass
        finally:
            upstream.close()

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = forward
