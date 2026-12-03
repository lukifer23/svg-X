#!/usr/bin/env python3
import http.client
import json
from pathlib import Path
import subprocess
import sys
import os
import socket
import time

executable = Path(os.environ.get("SVGX_NATIVE_EXECUTABLE", Path(__file__).parent / "build/svgx-native-prototype"))
proc = subprocess.Popen([str(executable), "--serve-test"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    port = int(proc.stdout.readline().strip())
    def get(path, method="GET"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request(method, path)
        response = conn.getresponse()
        result = (response.status, dict(response.getheaders()), response.read())
        conn.close()
        return result
    status, headers, body = get("/")
    assert status == 200 and b"SVG-X" in body
    assert "content-security-policy" in {x.lower() for x in headers}
    status, _, body = get("/api/health")
    assert status == 200 and json.loads(body) == {"ok": True, "lanEnabled": True}
    assert get("/%2e%2e/etc/passwd")[0] == 400
    assert get("/api/health", "POST")[0] == 400
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", "/", headers={"X-Large": "x" * 9000})
    response = conn.getresponse()
    assert response.status == 431
    response.read(); conn.close()
    # Keep the request open after crossing the parser limit. The server must
    # deliver 431 while the rest of the request is still arriving.
    with socket.create_connection(("127.0.0.1", port), timeout=5) as fragmented:
        fragmented.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\nX-Large: " + b"x" * 8300)
        response = http.client.HTTPResponse(fragmented)
        response.begin()
        fragmented.sendall(b"x" * 16000 + b"\r\n\r\n")
        assert response.status == 431 and response.read() == b"Request too large"
        response.close()
    status, headers, body = get("/", "HEAD")
    assert status == 200 and not body and int(headers["Content-Length"]) > 0
    held = []
    try:
        for _ in range(64):
            client = socket.create_connection(("127.0.0.1", port), timeout=5)
            client.sendall(b"GET / HTTP/1.1\r\n")
            held.append(client)
        time.sleep(0.2)
        extra = socket.create_connection(("127.0.0.1", port), timeout=5)
        extra.settimeout(5)
        try:
            try:
                extra.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
                assert extra.recv(1024) == b""
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError): pass
        finally:
            extra.close()
    finally:
        for client in held: client.close()
    for _ in range(30):
        try:
            if get("/api/health")[0] == 200: break
        except (OSError, http.client.HTTPException): pass
        time.sleep(0.1)
    else: raise AssertionError("LAN service did not recover after idle connections closed")
    print("LAN static client, health, headers, traversal, method, HEAD, request-size and connection-limit checks passed.")
finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except subprocess.TimeoutExpired: proc.kill(); proc.wait()

# Exercise the opt-in dual-stack listener when the host supports IPv6 loopback.
try:
    probe = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
    probe.bind(("::1", 0))
    probe.close()
except OSError:
    print("IPv6 loopback unavailable; dual-stack check skipped.")
else:
    proc = subprocess.Popen([str(executable), "--serve-dual-test"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        port = int(proc.stdout.readline().strip())
        for host in ("127.0.0.1", "::1"):
            conn = http.client.HTTPConnection(host, port, timeout=5)
            conn.request("GET", "/api/health")
            response = conn.getresponse()
            assert response.status == 200 and json.loads(response.read())["ok"]
            conn.close()
        print("Dual-stack IPv4 and IPv6 listener passed.")
    finally:
        proc.terminate()
        try: proc.wait(timeout=5)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()
