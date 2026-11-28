# Shadow Cloud server

Optional GPU backend for Shadow, run on a rented Vast.ai GPU. Chats stay private:

- **Model:** Mistral Small 3.2 24B Instruct (Q4_K_M GGUF) on llama.cpp, bound to localhost only.
- **Proxy (`server.py`):** the only public endpoint, reached through a Cloudflare quick tunnel (HTTPS).
  - The browser makes a fresh P-256 key each session. Each request is sealed with AES-256-GCM under
    HKDF-SHA256(ECDH(browser key, server key)); replies stream back sealed the same way.
  - The server's public key is pinned in the app build (`CLOUD_PUBKEY` in `src/config.ts`); the app refuses any server without it.
  - No request logging (aiohttp access log off, llama.cpp logs timings only). Nothing is written to disk.
    Verified by sending a unique canary string and grepping the whole server for it: 0 files.
  - CORS allows only `https://kaikiz17.github.io`.
- **Sleep/wake:** the server stops itself (Vast per-instance key) after 20 idle minutes once its awake window ends,
  with a hard cap of 3 hours. `start.sh` runs on every boot and publishes the new tunnel URL; the app reads it from
  `public/cloud.json` together with an `until` time and never contacts the server outside that window.
