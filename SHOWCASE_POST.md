# Showcase draft

Post this on X. Demo: https://kaikiz17.github.io/Shadow/ · Code: https://github.com/Kaikiz17/Shadow

Tag @vast_ai and add #BuiltOnVast. Keep the post public until 4 December. On deadline day, DM the post link to @vast_ai.

---

## Main post (paste this)

I built Shadow for the @vast_ai Fall 2026 Showcase. #BuiltOnVast

A private AI that feels like just Shadow: your messages are end-to-end encrypted and not stored. It runs a 24B model on a Vast GPU that wakes when someone sends a message and sleeps when they're done.

https://kaikiz17.github.io/Shadow/

---

## Optional thread

2/ Every message is sealed in the browser with AES-256-GCM. The key is made on the device for that session (ECDH P-256) with a server key pinned in the app, on top of TLS. The server keeps no logs and stores nothing. Each reply carries a plain-language receipt: encrypted, not stored.

3/ The GPU is not on 24/7. When someone sends a message, a tiny always-on worker (the Vast key never sits in the browser) starts the instance if it's asleep. The app shows a quiet “waking up” state, then talks directly to the tunnel once the pinned key checks out. After 20 idle minutes, the instance stops itself.

4/ Open the network seal: other hosts stay blocked. Flip on airplane mode after a reply and your encrypted copy is still on the device. The UI never talks about clouds, GPUs or models — it just feels like a private assistant.

5/ Reused, not rewritten: Mistral Small 3.2 (Mistral AI, Apache-2.0), llama.cpp, cloudflared. New: the private shell, the encrypted protocol and server, wake-on-demand, the network seal and receipts.

Code: https://github.com/Kaikiz17/Shadow
