# Showcase draft

Post this on X. Demo: https://kaikiz17.github.io/Shadow/ · Code: https://github.com/Kaikiz17/Shadow

Tag @vast_ai and add #BuiltOnVast. Keep the post public until 4 December. On deadline day, DM the post link to @vast_ai.

---

## Main post (277 characters, paste this)

I built Shadow for the @vast_ai Fall 2026 Showcase. #BuiltOnVast

A private AI in your browser. After one download it works offline. Chats stay encrypted on-device; the seal reads 0 bytes sent.

Smart is Qwen3-0.6B on WebGPU; phones use Lite.
https://kaikiz17.github.io/Shadow/

---

## Optional thread

2/ After the model is saved, a chat opens no connection. A leak test tries to reach another site and shows the block. The only download is the model itself, once, with none of your text attached.

3/ I fine-tuned on Vast.ai into a short, privacy-honest persona. Two LoRA attempts on an RTX 3060 in Texas: 90.3 active GPU minutes, $0.38, cap $1.50. Both scored below the untouched checkpoint (knowledge 0.950 → 0.917, persona 0.894 → 0.818), so Shadow ships the base weights. The failed runs still meet the GPU-hour rule, and the receipt is in the repo.

4/ Smart uses Qwen3-0.6B when the device has a fast GPU. Phones without one use Lite (SmolLM2-135M), so the demo still answers. Reused, not rewritten: Qwen3 and Qwen2.5 (Alibaba, Apache-2.0), SmolLM2 (Hugging Face, Apache-2.0), Transformers.js, and ONNX Runtime. The private shell, the network seal, and the training work are new.

Code: https://github.com/Kaikiz17/Shadow
