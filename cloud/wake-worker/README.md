# Shadow wake worker

A small always-on Cloudflare Worker that starts the Vast.ai instance when someone
sends a message, and tells the app when it is ready. The Vast API key lives only
here, as a Worker secret — never in the browser or the GitHub Pages build.

The worker does not proxy chat. The instance still publishes its tunnel URL (as
the Vast label, and optionally by `POST /report`). The app reads that URL from
`GET /status`, checks the pinned key, and talks to the tunnel with the existing
end-to-end encryption.

## Endpoints

- `GET /status` — `{ state: "asleep"|"waking"|"ready"|"blocked", url? }`
- `POST /wake` — start the instance if it is stopped; no-op if it is already up
- `POST /report` — signed URL publish from the instance (optional; label is enough)
- CORS is limited to `https://kaikiz17.github.io`
- Refuses to start if Vast credit is below $1.70
- At most 3 starts per hour

## Deploy

This cannot be published from the box without a Cloudflare account.

1. Create a free Cloudflare account, or log in to yours.
2. From this folder, run `npx wrangler login` (or set `CLOUDFLARE_API_TOKEN`).
3. `npx wrangler deploy`
4. `npx wrangler secret put VAST_API_KEY` (the Vast key)
5. Optional, for `/report`: `npx wrangler secret put REPORT_SECRET` and set the
   same value as `REPORT_SECRET` plus `WAKE_REPORT_URL` on the instance.
6. Put the worker URL in `public/cloud.json` as `"wake": "https://shadow-wake.<account>.workers.dev"`
   and add that exact origin to `VITE_WAKE_ORIGIN` so the content security policy
   allows it. Then rebuild and deploy Pages.

Idle auto-stop on the instance stays at 20 minutes. The worker is only needed to
start it again.

## Box-hosted fallback

If a Cloudflare account is not available, `python3 wake-server.py` in this folder
is the same API, meant to run on the box and be exposed with a Cloudflare quick
tunnel. That is not reliable: this box is replaced from time to time, the process
and tunnel die with it, and the tunnel URL changes. Use it only as a temporary
bridge until the Worker is deployed — not for judges hitting the live site unattended.
