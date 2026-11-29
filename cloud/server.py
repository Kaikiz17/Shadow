"""Shadow Cloud proxy: end-to-end encrypted chat in front of a local llama-server.
Never logs or stores request contents. Only listens on localhost; cloudflared exposes it over HTTPS."""
import asyncio, base64, hashlib, hmac, json, os, secrets, time, subprocess
from aiohttp import web, ClientSession, ClientTimeout
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization, hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HOME = "/root/shadow"
KEY_FILE = f"{HOME}/server_key.pem"
LLAMA = "http://127.0.0.1:8080/v1/chat/completions"
ALLOW = {o.strip() for o in os.environ.get("ALLOW_ORIGINS", "https://kaikiz17.github.io").split(",") if o.strip()}
IDLE_MIN = float(os.environ.get("IDLE_MIN", "20"))
MAX_HOURS = float(os.environ.get("MAX_HOURS", "4"))
MODEL = os.environ.get("MODEL_NAME", "Mistral-Small-3.2-24B")
TEMP = float(os.environ.get("TEMP", "0.15"))
ADMIN = os.environ.get("ADMIN_SECRET", "").encode()
INFO = b"shadow-cloud-v1"
BOOT = time.time()
last_activity = time.time()
sem = asyncio.Semaphore(4)

def load_key():
    if os.path.exists(KEY_FILE):
        return serialization.load_pem_private_key(open(KEY_FILE, "rb").read(), None)
    key = ec.generate_private_key(ec.SECP256R1())
    fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT, 0o600)
    os.write(fd, key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    os.close(fd)
    return key

KEY = load_key()
PUB = KEY.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
PUB_B64 = base64.b64encode(PUB).decode()

def derive(epk: bytes) -> bytes:
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), epk)
    shared = KEY.exchange(ec.ECDH(), peer)
    return HKDF(hashes.SHA256(), 32, salt=epk + PUB, info=INFO).derive(shared)

def allowed():
    try:
        return {o.strip() for o in open(f"{HOME}/origins").read().split(",") if o.strip()}
    except Exception:
        return ALLOW

def cors(request, resp):
    origin = request.headers.get("Origin", "")
    if origin in allowed():
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Access-Control-Max-Age"] = "600"
    resp.headers["Cache-Control"] = "no-store"
    return resp

def awake_until() -> float:
    try:
        return float(open(f"{HOME}/awake_until").read().strip())
    except Exception:
        return 0.0

async def health(request):
    return cors(request, web.json_response({"ok": True, "model": MODEL, "pub": PUB_B64, "v": 1, "ready": await llama_ready(), "selfstop": bool(os.environ.get("CONTAINER_API_KEY"))}))

async def llama_ready():
    try:
        async with ClientSession(timeout=ClientTimeout(total=2)) as s:
            async with s.get("http://127.0.0.1:8080/health") as r:
                return r.status == 200
    except Exception:
        return False

async def admin(request):
    """Box-only maintenance, authenticated with HMAC(ADMIN_SECRET). Never returns chat content."""
    if not ADMIN:
        return web.Response(status=404)
    try:
        body = await request.json()
        msg = f"{body['ts']}:{body['cmd']}:{body.get('arg', '')}".encode()
        if not hmac.compare_digest(hmac.new(ADMIN, msg, hashlib.sha256).hexdigest(), body["sig"]) or abs(time.time() - float(body["ts"])) > 120:
            return web.Response(status=403)
    except Exception:
        return web.Response(status=400)
    cmd, arg = body["cmd"], str(body.get("arg", ""))
    if cmd == "awake_until":
        open(f"{HOME}/awake_until", "w").write(str(float(arg)))
        return web.json_response({"awake_until": float(arg)})
    if cmd == "origins":
        open(f"{HOME}/origins", "w").write(arg)
        return web.json_response({"origins": sorted(allowed())})
    if cmd == "grep":  # privacy check: count files containing a canary string anywhere we could log
        r = subprocess.run(["grep", "-rlsF", arg, "/root", "/tmp", "/var/log", "/app"], capture_output=True, text=True, timeout=120)
        files = [f for f in r.stdout.split("\n") if f]
        return web.json_response({"files": files})
    if cmd == "status":
        return web.json_response({"uptime": time.time() - BOOT, "idle": time.time() - last_activity, "awake_until": awake_until(), "log": open(f"{HOME}/proxy.log").read()[-2000:]})
    if cmd == "update":  # signed code update, applied on next boot
        open(f"{HOME}/override.tgz", "wb").write(base64.b64decode(arg))
        return web.json_response({"saved": True})
    if cmd == "diag":
        def sh(c):
            return subprocess.run(["bash", "-c", c], capture_output=True, text=True, timeout=30).stdout[-1500:]
        return web.json_response({"llama": sh(f"tail -c 1500 {HOME}/llama.log"), "gpu": sh("nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader"),
                                  "ps": sh("ps -eo pid,etime,cmd | grep -E 'llama|server.py|cloudflared' | grep -v grep | cut -c1-120")})
    if cmd == "stop":
        await asyncio.get_running_loop().run_in_executor(None, stop_self)
        return web.json_response({"stopping": True})
    return web.Response(status=400)

async def options(request):
    if request.headers.get("Origin", "") not in allowed():
        return web.Response(status=403)
    return cors(request, web.Response(status=204))


IMAGE_PREFIXES = ("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")
MAX_IMAGE_CHARS = 2_000_000

def content_size(content):
    if isinstance(content, str):
        return len(content)
    return sum(len(p.get("text") or "") + len((p.get("image_url") or {}).get("url") or "") for p in content)

def normalize_messages(raw):
    """Accepts string or OpenAI-style multimodal content. Never logs or writes image bytes."""
    out = []
    for m in (raw or [])[-24:]:
        role = m.get("role")
        if role not in ("system", "user", "assistant"):
            continue
        content = m.get("content")
        if isinstance(content, list):
            parts = []
            for p in content:
                if not isinstance(p, dict):
                    continue
                typ = p.get("type")
                if typ == "text":
                    text = str(p.get("text") or "")[:24000]
                    if text:
                        parts.append({"type": "text", "text": text})
                elif typ == "image_url":
                    iu = p.get("image_url")
                    url = iu.get("url") if isinstance(iu, dict) else iu
                    url = str(url or "")
                    if url.startswith(IMAGE_PREFIXES) and len(url) <= MAX_IMAGE_CHARS:
                        parts.append({"type": "image_url", "image_url": {"url": url}})
            if parts:
                out.append({"role": role, "content": parts})
        else:
            text = str(content or "")[:24000]
            if text:
                out.append({"role": role, "content": text})
    while len(out) > 1 and sum(content_size(m["content"]) for m in out) > 2_400_000:
        out.pop(0)
    while out and out[0]["role"] != "user" and out[0]["role"] != "system":
        out.pop(0)
    return out

async def chat(request):
    global last_activity
    origin = request.headers.get("Origin", "")
    if origin not in allowed():
        return web.Response(status=403)
    last_activity = time.time()
    try:
        body = await request.json()
        epk = base64.b64decode(body["epk"])
        key = derive(epk)
        plain = AESGCM(key).decrypt(base64.b64decode(body["iv"]), base64.b64decode(body["ct"]), INFO)
        req = json.loads(plain)
        if abs(time.time() * 1000 - float(req["ts"])) > 300_000:
            raise ValueError("stale")
        messages = normalize_messages(req.get("messages"))
        if not messages:
            raise ValueError("empty")
        if sum(content_size(m["content"]) for m in messages) > 2_400_000:
            raise ValueError("too long")
        max_tokens = max(16, min(int(req.get("max_tokens", 1024)), 2048))
    except Exception:
        return cors(request, web.Response(status=400, text="bad request"))
    aes = AESGCM(key)
    resp = cors(request, web.StreamResponse(status=200, headers={"Content-Type": "text/plain; charset=utf-8", "X-Accel-Buffering": "no"}))
    await resp.prepare(request)

    async def send(obj):
        iv = secrets.token_bytes(12)
        line = base64.b64encode(iv + aes.encrypt(iv, json.dumps(obj).encode(), INFO)).decode() + "\n"
        await resp.write(line.encode())

    tokens = 0
    async with sem:
        payload = {"messages": messages, "stream": True, "max_tokens": max_tokens, "temperature": TEMP, "top_p": 0.95,
                   "chat_template_kwargs": {"enable_thinking": False}}
        try:
            async with ClientSession(timeout=ClientTimeout(total=600, sock_read=90)) as s:
                async with s.post(LLAMA, json=payload) as r:
                    if r.status != 200:
                        await send({"error": f"model error {r.status}"})
                        return resp
                    in_think = False
                    async for raw in r.content:
                        line = raw.decode("utf-8", "ignore").strip()
                        if not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            delta = json.loads(data)["choices"][0]["delta"].get("content") or ""
                        except Exception:
                            continue
                        if not delta:
                            continue
                        if "<think>" in delta:
                            in_think = True
                        if in_think:
                            if "</think>" not in delta:
                                continue
                            in_think = False
                            delta = delta.split("</think>", 1)[1]
                        tokens += 1
                        last_activity = time.time()
                        if delta:
                            await send({"t": delta})
            await send({"done": True, "tokens": tokens})
        except (ConnectionResetError, asyncio.CancelledError):
            raise
        except Exception:
            try:
                await send({"error": "model unavailable"})
            except Exception:
                pass
    last_activity = time.time()
    return resp

def stop_self():
    cid, key = os.environ.get("CONTAINER_ID"), os.environ.get("CONTAINER_API_KEY")
    subprocess.run(["curl", "-s", "-X", "PUT", f"https://console.vast.ai/api/v0/instances/{cid}/",
                    "-H", f"Authorization: Bearer {key}", "-H", "Content-Type: application/json", "-d", '{"state":"stopped"}'],
                   timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

async def watchdog(app):
    async def loop():
        while True:
            await asyncio.sleep(30)
            now = time.time()
            idle = now - last_activity > IDLE_MIN * 60
            hard = now - BOOT > MAX_HOURS * 3600 and now > awake_until()
            if (idle and now > awake_until()) or hard:
                print("auto-stop", "hard" if hard else "idle", flush=True)
                await asyncio.get_running_loop().run_in_executor(None, stop_self)
                await asyncio.sleep(120)
    app["wd"] = asyncio.create_task(loop())

app = web.Application(client_max_size=4 * 1024 * 1024)
app.router.add_get("/health", health)
app.router.add_route("OPTIONS", "/{tail:.*}", options)
app.router.add_post("/chat", chat)
app.router.add_post("/admin", admin)
app.on_startup.append(watchdog)
if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=8000, access_log=None, print=None)
