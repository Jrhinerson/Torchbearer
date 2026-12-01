from socket import AF_INET, SOCK_STREAM
from unittest.mock import Mock

import pytest

from . import browser_proxy


@pytest.mark.parametrize(
    "url",
    ["https://example.com:8443/", "http://example.com:8080/", "https://[2606:4700::1111]:443/"],
)
def test_public_navigation_uses_public_scope(url):
    assert browser_proxy.preview_scope(url) is None


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com:65536",
        "https://user@example.com",
        "file:///tmp/page",
        "https://localhost",
    ],
)
def test_unsupported_preview_addresses_are_rejected(url):
    with pytest.raises(ValueError):
        browser_proxy.preview_scope(url)


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.1",
        "169.254.169.254",
        "100.64.0.1",
        "224.0.0.1",
        "::ffff:127.0.0.1",
        "64:ff9b::a00:1",
        "2002:7f00:1::1",
    ],
)
def test_public_proxy_rejects_nonpublic_dns_answers(monkeypatch, address):
    resolve = Mock(return_value=[(AF_INET, SOCK_STREAM, 0, "", (address, 443))])
    open_socket = Mock()
    monkeypatch.setattr(browser_proxy, "getaddrinfo", resolve)
    monkeypatch.setattr(browser_proxy, "socket", open_socket)

    with pytest.raises(PermissionError):
        browser_proxy.connect_public("example.com", 443)

    open_socket.assert_not_called()


def test_public_proxy_connects_to_the_validated_address(monkeypatch):
    destination = ("93.184.216.34", 443)
    resolve = Mock(return_value=[(AF_INET, SOCK_STREAM, 0, "", destination)])
    open_socket = Mock()
    monkeypatch.setattr(browser_proxy, "getaddrinfo", resolve)
    monkeypatch.setattr(browser_proxy, "socket", open_socket)

    assert browser_proxy.connect_public("example.com", 443) is open_socket.return_value
    resolve.assert_called_once_with("example.com", 443, type=SOCK_STREAM)
    open_socket.return_value.connect.assert_called_once_with(destination)
