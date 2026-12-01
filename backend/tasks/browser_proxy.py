"""Keep Chromium's network traffic within the task browser's selected scope."""

from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address, ip_network
from select import select
from socket import SOCK_STREAM, create_connection, getaddrinfo, socket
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


DEV_HOSTS = {"localhost", "127.0.0.1", "::1"}
PUBLIC_IPV6 = ip_network("2000::/3")
IPV6_TRANSITION = (ip_network("2001::/32"), ip_network("2002::/16"))


def preview_scope(url: str) -> tuple[str, int] | None:
    """Return the selected loopback origin, or None for a public web session."""
    message = "Enter a public HTTP or HTTPS address, or an HTTP localhost address."
    if not url or len(url) > 2048 or any(ord(char) <= 32 for char in url) or "\\" in url:
        raise ValueError(message)
    try:
        parsed = urlsplit(url)
        default_port = {"http": 80, "https": 443}[parsed.scheme]
        port = parsed.port if parsed.port is not None else default_port
    except (KeyError, ValueError) as error:
        raise ValueError(message) from error
    host = parsed.hostname
    if not host or parsed.username is not None or not port:
        raise ValueError(message)
    if host in DEV_HOSTS:
        if parsed.scheme != "http":
            raise ValueError("Use HTTP for a localhost dev server.")
        if port in {settings.FRONTEND_PORT, settings.BACKEND_PORT}:
            raise ValueError("Enter the port of your dev server instead of Torchbearer's port.")
        return host, port
    return None


def connect_public(host, port):
    # Connect to the checked socket address directly. Resolving the name again here
    # would let a host return a different address between validation and connection.
    candidates = getaddrinfo(host, port, type=SOCK_STREAM)
    addresses = [ip_address(candidate[4][0]) for candidate in candidates]
    if not addresses or not all(
        address.is_global
        and not address.is_multicast
        and (
            address.version == 4
            or (address in PUBLIC_IPV6 and not any(address in net for net in IPV6_TRANSITION))
        )
        for address in addresses
    ):
        raise PermissionError("Only public destinations are available in this session.")
    for family, kind, protocol, _, destination in candidates:
        upstream = socket(family, kind, protocol)
        try:
            upstream.settimeout(3)
            upstream.connect(destination)
        except OSError:
            upstream.close()
        else:
            return upstream
    raise OSError("Could not connect to the site.")


def forwarded_headers(headers):
    excluded = HOP_HEADERS | {
        key.strip().lower() for key in headers.get("Connection", "").split(",")
    }
    return [(key, value) for key, value in headers.items() if key.lower() not in excluded]


class PreviewProxy(ThreadingHTTPServer):
    def __init__(self, scope: tuple[str, int] | None):
        self.scope = scope
        self.closing = False
        super().__init__(("127.0.0.1", 0), PreviewProxyRequest)
        self.thread = Thread(target=self.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_port}"

    def close(self):
        self.closing = True
        self.shutdown()
        self.server_close()


class PreviewProxyRequest(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, format, *args):
        pass

    def proxy_error(self, status, reason):
        self.send_response_only(status)
        self.send_header("X-Torchbearer-Preview-Error", reason)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_CONNECT(self):
        # A HTTPS tunnel forwards TCP to the verified destination. Chromium still
        # negotiates TLS and verifies the site's certificate itself.
        try:
            url = urlsplit(f"https://{self.path}")
            if (
                self.server.scope is not None
                or url.port is None
                or url.path
                or url.query
                or url.fragment
                or preview_scope(url.geturl()) is not None
            ):
                raise ValueError
            upstream = connect_public(url.hostname, url.port)
        except PermissionError, ValueError:
            self.proxy_error(403, "blocked")
            return
        except OSError:
            self.proxy_error(502, "unreachable")
            return
        with upstream:
            self.send_response_only(200, "Connection Established")
            self.end_headers()
            peers = {self.connection: upstream, upstream: self.connection}
            try:
                while not self.server.closing:
                    ready, _, _ = select(list(peers), [], [], 1)
                    for source in ready:
                        data = source.recv(65536)
                        if not data:
                            return
                        peers[source].sendall(data)
            except OSError:
                pass

    def forward(self):
        try:
            scope = preview_scope(self.path)
            url = urlsplit(self.path)
            if scope != self.server.scope or url.scheme != "http":
                raise ValueError
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.proxy_error(403, "blocked")
            return
        if not 0 <= size <= 2 * 1024 * 1024 or self.headers.get("Transfer-Encoding"):
            self.send_error(413)
            return

        host, port = url.hostname, url.port or 80
        address = "127.0.0.1" if host == "localhost" else host
        upstream = HTTPConnection(address, port, timeout=5)
        path = url.path or "/"
        if url.query:
            path += "?" + url.query
        authority = f"[{host}]" if host == "::1" else host
        headers = {
            key: value for key, value in forwarded_headers(self.headers) if key.lower() != "host"
        }
        headers["Host"] = authority if port == 80 else f"{authority}:{port}"
        try:
            if scope is None:
                upstream.sock = connect_public(host, port)
            elif host == "localhost":
                try:
                    upstream.connect()
                except OSError:
                    upstream.sock = create_connection(("::1", port), upstream.timeout)
            upstream.request(self.command, path, self.rfile.read(size) if size else None, headers)
            response = upstream.getresponse()
        except PermissionError:
            upstream.close()
            self.proxy_error(403, "blocked")
            return
        except OSError, HTTPException, ValueError:
            upstream.close()
            self.proxy_error(502, "unreachable")
            return

        try:
            self.send_response_only(response.status)
            for key, value in forwarded_headers(response.headers):
                if key.lower() != "x-torchbearer-preview-error":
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
