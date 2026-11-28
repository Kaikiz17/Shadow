# Showcase draft

Post this on X. Demo: https://kaikiz17.github.io/Shadow/ · Code: https://github.com/Kaikiz17/Shadow

Tag @vast_ai and add #BuiltOnVast. Keep the post public until 4 December. On deadline day, DM the post link to @vast_ai.

---

## Main post (paste this)

I built Shadow for the @vast_ai Fall 2026 Showcase. #BuiltOnVast

A private AI with two engines: a 24B model on my own Vast GPU, end-to-end encrypted with nothing stored, and an on-device model that still answers offline.

https://kaikiz17.github.io/Shadow/

---

## Optional thread

2/ Cloud mode runs Mistral Small 3.2 24B on an RTX 3090 I rent on Vast.ai. Your browser makes a fresh key each session and seals every message with AES-256-GCM (ECDH P-256) to a server key pinned in the app, on top of TLS. The server keeps no logs and stores nothing. Each reply carries a receipt with the ciphertext bytes sent.

3/ Flip the switch to On-device, or lose signal, and Shadow answers from a model in your browser (Qwen3-0.6B on WebGPU, SmolLM2 on phones). The seal then reads 0 bytes sent, and the leak test shows every other site blocked.

4/ To keep it cheap, the GPU sleeps when nobody is chatting and wakes for demo hours, so the whole cloud side runs on a few dollars of Vast credit. Chats stay encrypted on your device either way.

5/ Reused, not rewritten: Mistral Small 3.2 (Mistral AI, Apache-2.0), llama.cpp, Qwen3 (Apache-2.0), SmolLM2 (Apache-2.0), Transformers.js, ONNX Runtime, cloudflared. New: the private shell, the encrypted cloud protocol and server, the network seal and receipts.

Code: https://github.com/Kaikiz17/Shadow
