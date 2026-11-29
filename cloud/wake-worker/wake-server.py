#!/usr/bin/env python3
"""Box-hosted fallback for the wake worker. Same routes, Vast key from the store or env.
Not always-on: this process dies if the box is replaced or the shell stops.
The browser must never receive the Vast key; this process holds it.
"""
import json, os, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

INSTANCE_ID = os.environ.get("INSTANCE_ID", "63063845")
FLOOR = float(os.environ.get("CREDIT_FLOOR", "1.70"))
MAX_STARTS = int(os.environ.get("MAX_STARTS_PER_HOUR", "3"))
ALLOW = os.environ.get("ALLOW_ORIGIN", "https://kaikiz17.github.io")
KEY_PATH = os.environ.get(
    "VAST_API_KEY_FILE",
    "/cursor/stores/store-eb61d57f-ede0-472a-92e8-99348efe65f4/secrets/vast_api_key",
)
VAST = "https://console.vast.ai/api/v0"
STARTS = []
WAKING_UNTIL = 0
REPORTED = {"url": "", "at": 0}


def key():
    return os.environ.get("VAST_API_KEY") or Path(KEY_PATH).read_text().strip()


def vast(method, path, payload=None):
    req = urllib.request.Request(
        VAST + path,
        data=None if payload is None else json.dumps(payload).encode(),
        method=method,
        headers={"Authorization": f"Bearer {key()}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def parse_url(label):
    import re
    m = re.search(r"https://[a-z0-9-]+\.trycloudflare.com", label or "")
    return m.group(0) if m else ""


def instance():
    data = vast("GET", f"/instances/{INSTANCE_ID}/")
    return data.get("instances") or data


def prune(now):
    global STARTS
    STARTS = [t for t in STARTS if now - t < 3600]
    return STARTS


def status_body():
    inst = instance()
    now = time.time()
    url = (REPORTED["url"] if now - REPORTED["at"] < 1800 else "") or parse_url(inst.get("label"))
    actual = inst.get("actual_status") or inst.get("cur_state") or ""
    intended = inst.get("intended_status") or inst.get("next_state") or ""
    running = actual == "running" or intended == "running"
    if running and url:
        return {"state": "ready", "url": url}
    if running or now < WAKING_UNTIL:
        out = {"state": "waking"}
        if url:
            out["url"] = url
        return out
    return {"state": "asleep"}


def do_wake():
    global WAKING_UNTIL
    st = status_body()
    if st["state"] in ("ready", "waking"):
        return st
    user = vast("GET", "/users/current/")
    if float(user.get("credit") or 0) < FLOOR:
        return {"state": "blocked"}
    now = time.time()
    if len(prune(now)) >= MAX_STARTS:
        return {"state": "blocked"}
    inst = instance()
    vast("PUT", f"/instances/{INSTANCE_ID}/", {"state": "running", "label": inst.get("label") or "shadow waking"})
    STARTS.append(now)
    WAKING_UNTIL = now + 15 * 60
    return {"state": "waking"}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def cors(self, status=200, body=None):
        origin = self.headers.get("Origin", "")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        if origin == ALLOW:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        if body is not None and status != 204:
            self.wfile.write(json.dumps(body).encode())

    def do_OPTIONS(self):
        origin = self.headers.get("Origin", "")
        self.cors(204 if origin == ALLOW else 403)

    def do_GET(self):
        origin = self.headers.get("Origin", "")
        if origin and origin != ALLOW:
            return self.cors(403, {"state": "asleep"})
        if self.path.split("?")[0] == "/status":
            try:
                return self.cors(200, status_body())
            except Exception:
                return self.cors(200, {"state": "asleep"})
        self.cors(404, {"ok": False})

    def do_POST(self):
        path = self.path.split("?")[0]
        origin = self.headers.get("Origin", "")
        if path == "/wake":
            if origin != ALLOW:
                return self.cors(403, {"state": "asleep"})
            try:
                return self.cors(200, do_wake())
            except Exception:
                return self.cors(200, {"state": "asleep"})
        self.cors(404, {"ok": False})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8787"))
    print(f"shadow-wake fallback on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
