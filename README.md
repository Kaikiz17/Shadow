# Shadow

Shadow is a private assistant that runs in the browser. After the app and its model have been saved on the device, a chat does not open a connection. Chats are encrypted in IndexedDB. A counter on the page stays at **0 bytes sent**, and a leak test shows that a call to another site is blocked.

The assistant is Qwen2.5-0.5B-Instruct when the browser has WebGPU. Browsers without WebGPU use SmolLM2-135M on WASM so the page still answers. A one-line switch in `src/config.ts` points the WebGPU path at a LoRA fine-tune once you have trained it on Vast.ai.

Camera questions are not in this build. A second vision model is another large download and a second model in memory. On a mid-range phone that combination often freezes the tab and takes the chat with it, so it was cut.

## Run it

```bash
npm install
npm run fetch-model
npm run build
npm run preview
```

Open `http://127.0.0.1:47291`. The first launch downloads nothing from the public internet: `fetch-model` already saved the weights under `public/models/`, and the page is only allowed to connect to itself.

Create a passphrase of at least 8 characters. It is not stored. Reloading locks the vault. If you forget the passphrase, use **Wipe everything** and start over. Old chats cannot be recovered.

`npm run dev` is the same UI with hot reload. Offline install is the production build (`preview` or a static host), because that is the build that registers the service worker.

## Deploy on GitHub Pages

GitHub Pages is the host for this project. It serves the app shell. It cannot store the weights: the Qwen ONNX file is 461 MB and the SmolLM file is 131 MB, and GitHub rejects any file over 100 MB (and warns above 50 MB). The Pages build therefore leaves the weights on Hugging Face and downloads them once. The ONNX Runtime files shipped with the site are about 26 MB each, under that warning.

GitHub Pages also cannot set HTTP headers. The service worker adds `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` when it serves the page, then reloads once so the tab can become cross-origin isolated and use more than one WASM thread. If that does not stick, Shadow stays on one WASM thread. Chat still runs.

A project site is published at `https://<user>.github.io/<repo>/`. The workflow sets Vite's `base` from the repository name. A user site whose repository is `<user>.github.io` keeps `base` at `/`.

The content security policy for that build allows this site plus `huggingface.co`, `*.huggingface.co`, and `*.hf.co`. Chat text is not part of those requests. After the weights are cached, the seal stays at 0 bytes sent. The leak test still blocks every other host. A local `npm run build` without `GITHUB_PAGES` keeps `connect-src 'self'` and the weights you downloaded with `npm run fetch-model`.

### Publish

This environment cannot sign in to your GitHub account, so the site is not live yet. Do this once:

1. Create a **public** repository on GitHub (Settings → your account). Free GitHub Pages for a personal account requires a public repo. Any name works. Use `<your-username>.github.io` only if you want the site at the domain root.
2. Push this project to that repository's `main` branch:
   ```bash
   git remote add github git@github.com:<your-username>/<repo>.git
   git push -u github main
   ```
3. On the repository, open **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
4. Open the **Actions** tab. The workflow "Deploy GitHub Pages" runs on that push. If GitHub asks you to approve the `github-pages` environment, approve it.
5. When the job is green, the site is `https://<your-username>.github.io/<repo>/` (or `https://<your-username>.github.io/` for a user site). The first visit downloads the model from Hugging Face. Later visits use the browser cache, including offline.

The measured fine-tune was worse than the base model, so Pages keeps loading `onnx-community/Qwen2.5-0.5B-Instruct`. The q8 export is still on disk at `training/outputs/browser/` (496 MB, not committed). To publish it anyway:

```bash
export HF_TOKEN=hf_...
python3 training/upload_hf.py <your-user>/shadow-qwen2.5-0.5b
```

The script reads `HF_TOKEN` and does not print it. There is no token in this environment, so the upload was not run. Only switch `ACTIVE_MODEL` to `"finetuned"` and set `VITE_FINETUNED_REPO` in `.github/workflows/pages.yml` if a later eval beats the base scores below.

`npm run fetch-model` is only for a self-hosted or local copy that keeps the weights on the same origin. Do not commit the ONNX files.

## Deploy anywhere else

Upload `dist/` from a normal `npm run build` (after `npm run fetch-model`) to the root of a static host. `dist/_headers` sets CSP, COOP, and COEP for Netlify and Cloudflare Pages. `vercel.json` does the same for Vercel. Those hosts can also serve the weights if you place them in `dist/models/`. Cloudflare Pages itself refuses files over 25 MB, which is why GitHub Pages plus Hugging Face is the path above.

## Privacy claims

| Claim | What enforces it |
| --- | --- |
| The page cannot call arbitrary sites | Content-Security-Policy. A local build is `connect-src 'self'`. The GitHub Pages build also allows `huggingface.co` and `*.hf.co` so the weights can be downloaded once |
| Weights are not committed | Qwen is 461 MB and SmolLM is 131 MB, over GitHub's 100 MB file limit. Pages loads the public Hugging Face copies. `local_files_only` stays on when the files are already on this origin |
| WASM and the app shell come from this origin | ONNX Runtime files are copied into `public/ort/` at build time (about 26 MB each, under GitHub's 50 MB warning) |
| After the first load, chat works offline | A service worker precaches the shell and caches `/models/` on first read |
| Chats are unreadable without the passphrase | AES-GCM in IndexedDB. The key is derived with PBKDF2 (210,000 iterations of SHA-256) and kept in memory only |
| You can see that nothing was uploaded | `public/net-monitor.js` patches `fetch`, XHR, `WebSocket`, and `sendBeacon` before the app starts, and counts request-body bytes |
| A call off-site fails closed | **Leak test** POSTs to `https://example.com/shadow-leak-probe` and opens a WebSocket there. Both should say **Blocked** |
| Wipe means wipe | **Wipe everything** deletes the database, Cache Storage, and the service worker registration, then reloads |

Same-origin reads (the HTML, the WASM, the model) are not "bytes sent". They have no request body. The seal is red only if an off-site attempt succeeds or a request body is actually sent.

The model weights are not encrypted. They are public files. The chats are.

## Architecture

```
browser
  net-monitor.js          counts outbound attempts before the app boots
  React UI                vault, chat, seal, self-destruct
  Transformers.js 4.x     WebGPU (Qwen2.5-0.5B q4f16) or WASM (SmolLM2-135M int8)
  IndexedDB + WebCrypto   ciphertext, with the expiry time in the clear so a locked tab can still delete
  service worker          precached shell, runtime cache for /models/
```

`src/config.ts` has the switch:

```ts
export const ACTIVE_MODEL = "base" as "base" | "finetuned";
```

`base` loads `public/models/base` (the published ONNX of Qwen2.5-0.5B-Instruct). That is the model the app ships. The Vast fine-tune scored below this checkpoint, so the switch stays on `"base"`. `public/models/fallback` is the WASM safety net and does not change.

Self-destruct is per chat: Off, 30 seconds, 5 minutes, 1 hour, or 24 hours. The deadline is stored in the clear. The message text is not. The default is Off, so a chat is not deleted unless you arm it.

Replies are capped at 128 new tokens. The prompt keeps the system instructions plus the most recent turns that fit in about 6,000 characters, so a long thread does not exhaust a phone.

## Train on Vast

```bash
export VAST_API_KEY=your_key_here
python3 training/vast_budget_run.py
```

The script rents one RTX 3060 or 3090 at or under $0.25/hour, attaches the SSH public key (the key has to be attached before the container will accept it), copies this `training/` tree, and runs `onstart.sh`. It destroys the instance on success and on failure. A live credit floor stops the run before total spend can pass $1.50, and before this process can add more than $1.00. `bash training/vast_run.sh` is an older launcher and is not what these runs used.

Qwen2.5 rather than Qwen3 because the 0.5B instruct checkpoint already has a public ONNX build, an Apache-2.0 license, and a LoRA setup that fits a 12 GB card. ONNX is the browser format, not MLC/WebLLM, because WebLLM has no WASM fallback.

Held-out eval is `training/eval.py`. Same Shadow system prompt, greedy decoding, stop token `<|im_end|>`. Persona score is the fraction of checks passed (no banned opener, no repeated loop, no claim of network access, short when asked, contains the gold answer when there is one). Knowledge score is whether the reply contains the gold fact. The app switches only when knowledge is strictly higher and persona is not lower. Neither attempt cleared that bar.

Active GPU time is an `nvidia-smi` sample every 20 seconds that counts only when utilization is at least 15%.

### Attempt 1

Logs: `training/attempts/attempt1/`. Instance `62825131`, RTX 3060, Texas, $0.1339/hour. 08:00:44–09:33:14 UTC (91.7 minutes rented, **84.3 active**). Recipe: LoRA rank 16 on attention and MLP, learning rate 2e-4, then a second epoch at 5e-5. 12,000 smol-smoltalk rows plus the persona lines repeated 8 times, truncated at 768 tokens. Most of those rows are longer than 768 tokens, so the loss usually never saw `<|im_end|>`.

Eval was 12 persona prompts and 12 knowledge prompts. The adapter repeated "pine" dozens of times, called Earth the closest planet, and said water freezes at 120°F.

| Metric | Base | Fine-tuned |
| --- | --- | --- |
| Persona adherence | 0.931 | 0.889 |
| Knowledge contains-gold | 0.917 | 0.750 |

### Attempt 2

Logs: `training/outputs/`. Instance `62838577`, RTX 3060, Texas, $0.1468/hour. Created 09:54:25 UTC, destroyed 10:06:46 UTC (12.4 minutes on the clock, **6.0 active**). The first SSH key registration had stored a path instead of the key, so the instance was rebooted once after `attach ssh` and then trained. Recipe, after the attempt 1 failure: attention-only LoRA rank 8, alpha 16, one epoch, learning rate 5e-5. 3,000 short smol-smoltalk answers (scanned 24,101) with the Shadow system prompt, kept only when the whole chat fit and the labels included `<|im_end|>` (3,051 rows kept, 47 dropped). Persona lines repeated twice, not eight times. No ONNX export, because the scores lost.

Eval was 20 persona prompts and 60 knowledge prompts. The adapter still glued "pine" into a loop, invented Accra's weather and a fake example.com quote, and said Jupiter is the ringed planet. Two knowledge misses are the scorer, not the model: both base and fine-tune said "six sides" and "eight planets", and the gold strings were the digits `6` and `8`. Those two items fail for both, so they do not change the ranking.

| Metric | Base | Fine-tuned |
| --- | --- | --- |
| Persona adherence | 0.894 | 0.818 |
| Knowledge contains-gold | 0.950 | 0.917 |
| Switch | no | knowledge did not improve, and persona fell |

### Spend

The account started at $5.00. Settled credit after attempt 2 is $4.6182, so total spend is **$0.38**. Attempt 1, including three destroyed false starts, was about $0.30. Attempt 2 was about $0.08, under the extra $1.20 cap. No instances were left running. Cumulative active GPU time is 90.3 minutes, which clears the contest's roughly 70 active minutes. The app stays on the published base ONNX.

## Checks

`npm test` covers the passphrase round trip, the self-destruct clock, and that the app's system prompt matches `training/persona_prompt.txt`.

`python3 training/tests/test_training.py` covers the scorer and that eval prompts are not in the training set.

`npx playwright test` runs the production build in headless Chromium. On this machine that test:

- saw `connect-src 'self'` on the response header and the meta tag
- created a vault, ran the leak test (fetch, XHR, and WebSocket all **Blocked**), and kept the counter at **0 bytes sent**
- loaded SmolLM2-135M-Instruct on WASM and received a reply, including after a reload with the network disabled
- deleted a chat 30 seconds after the self-destruct timer was armed
- at a 390px width, showed the chats button, the composer, and the seal
- wiped the vault and a cache sentinel

Not checked here: a physical phone, WebGPU, or the Qwen2.5-0.5B weights actually executing. This environment reported no WebGPU adapter, so the app took the WASM path on purpose. The Qwen files are on disk and selected when an adapter exists. iOS "Add to Home Screen" was not exercised.

## Credits

- [Qwen2.5-0.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct), Alibaba, Apache-2.0. Browser weights from [onnx-community/Qwen2.5-0.5B-Instruct](https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct).
- [SmolLM2-135M-Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct), Hugging Face, Apache-2.0, including its ONNX files.
- [smol-smoltalk](https://huggingface.co/datasets/HuggingFaceTB/smol-smoltalk), Hugging Face, Apache-2.0.
- [Transformers.js](https://huggingface.co/docs/transformers.js) and its ONNX Runtime Web build.
- [ONNX Runtime](https://onnxruntime.ai/), Microsoft, MIT.
- [Workbox](https://developer.chrome.com/docs/workbox), Google, MIT.
- [Radix UI](https://www.radix-ui.com/) dialogs, MIT. Buttons, inputs, and the dialog shell follow the shadcn pattern (Radix, class-variance-authority, tailwind-merge).
- [Tailwind CSS](https://tailwindcss.com/), [Vite](https://vite.dev/), [React](https://react.dev/).
- Source Sans 3 and Source Serif 4, Adobe, SIL Open Font License, via Fontsource.
- The persona lines in `training/data/persona.py` were written for Shadow.

## Limits

- The 135M fallback is a small model. It will be wrong, including on easy arithmetic. The seal does not make it smarter. Qwen2.5-0.5B is the model the fine-tune is for, and it needs WebGPU.
- 128 new tokens is the cap, so a request for a long essay will stop early.
- Encryption protects the chats from someone who has the database and not the passphrase. It does not protect a device that is already unlocked, and it is not an audited implementation.
- The service worker and Cache Storage can be cleared by the browser. If that happens before you needed offline, load the app once more while online.
- Both fine-tunes scored below the base model. The site keeps the published Qwen ONNX. Attempt 1's q8 export was not shipped.
- There is no camera, no account, and no server.
