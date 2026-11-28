# Showcase draft

Post this on X. The site is https://kaikiz17.github.io/shadow/ and the repo is https://github.com/Kaikiz17/shadow.

---

I built Shadow for the @vast_ai Fall 2026 Showcase. #BuiltOnVast

It is a private assistant in the browser. After the first load it stays on the device: a strict content security policy (`connect-src 'self'` on a self-hosted build; GitHub Pages also allows the one-time Hugging Face weight download), a service worker, encrypted local chats, and a live counter that reads 0 bytes sent. A leak test tries to call another site and shows the block.

The WebGPU model is Qwen2.5-0.5B-Instruct. Browsers without WebGPU fall back to SmolLM2-135M on WASM so a phone can still get a reply. I fine-tuned the Qwen checkpoint with LoRA into a short, privacy-honest persona called Shadow. Two attempts both scored worse than the base model, including a second run with a frozen MLP, a lower learning rate, and 60 knowledge questions. The site keeps the base weights.

Reused, not rewritten: Qwen2.5-0.5B-Instruct (Alibaba, Apache-2.0) and the onnx-community ONNX weights, SmolLM2-135M and smol-smoltalk (Hugging Face, Apache-2.0), Transformers.js, and ONNX Runtime. The persona lines and the offline shell are new.

GPU: RTX 3060, Texas, US
Active GPU time: 90.3 minutes (the contest asks for about 70)
Cost: $0.38. Cap was $1.50. No instances left running.
Eval: two LoRA attempts, both worse than the untouched Qwen checkpoint, so the site keeps the base weights. The larger eval (20 persona prompts, 60 knowledge prompts) went from persona 0.894 to 0.818 and knowledge 0.950 to 0.917. The first attempt (12 and 12) went from persona 0.931 to 0.889 and knowledge 0.917 to 0.750. The adapter repeated words and dropped facts.
Demo: https://kaikiz17.github.io/shadow/
Code: https://github.com/Kaikiz17/shadow

Camera Q&A is not in the build. A second vision model was too likely to run a mid-range phone out of memory and take the chat down with it.

---

Shorter version if the thread has to be one post:

Built Shadow for the @vast_ai Fall 2026 Showcase. #BuiltOnVast An on-device browser assistant: Qwen2.5-0.5B on WebGPU, SmolLM2 on WASM when WebGPU is missing, encrypted chats, and a counter that stays at 0 bytes sent. Two LoRA attempts on an RTX 3060 (90.3 active GPU minutes, $0.38). Reused Qwen, SmolLM2, smol-smoltalk, Transformers.js, ONNX Runtime. Knowledge 0.950 → 0.917 and persona 0.894 → 0.818, so the site keeps the base model. Demo: https://kaikiz17.github.io/shadow/
