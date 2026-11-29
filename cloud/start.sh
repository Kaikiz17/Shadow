#!/bin/bash
# Shadow Cloud boot script (Vast onstart). Chat content is never logged or stored.
# The 24B instruct model is unchanged; vision is added via a matching mmproj projector.
H=/root/shadow; mkdir -p $H; cd $H
MODEL_URL=${MODEL_URL:-https://huggingface.co/bartowski/mistralai_Mistral-Small-3.2-24B-Instruct-2506-GGUF/resolve/main/mistralai_Mistral-Small-3.2-24B-Instruct-2506-Q4_K_M.gguf}
MMPROJ_URL=${MMPROJ_URL:-https://huggingface.co/bartowski/mistralai_Mistral-Small-3.2-24B-Instruct-2506-GGUF/resolve/main/mmproj-mistralai_Mistral-Small-3.2-24B-Instruct-2506-bf16.gguf}
python3 -c "import aiohttp, cryptography" 2>/dev/null || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 python3-aiohttp python3-cryptography curl >/dev/null; }
[ -x $H/cloudflared ] || curl -fsSL -o $H/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x $H/cloudflared
if [ ! -f $H/model.gguf ]; then echo "SHADOW_STEP=download"; curl -fsSL -C - -o $H/model.part "$MODEL_URL" && mv $H/model.part $H/model.gguf; fi
if [ ! -f $H/mmproj.gguf ]; then echo "SHADOW_STEP=mmproj"; curl -fsSL -C - -o $H/mmproj.part "$MMPROJ_URL" && mv $H/mmproj.part $H/mmproj.gguf; fi
echo "SHADOW_STEP=start"
pkill -f llama-server; pkill -f server.py; pkill -f cloudflared; sleep 1
export LD_LIBRARY_PATH=/app:/usr/local/cuda/lib64:/usr/local/nvidia/lib64:${LD_LIBRARY_PATH:-}
LS=$(ls /app/llama-server /usr/local/bin/llama-server /llama-server 2>/dev/null | head -1)
MMPROJ_ARG=""
[ -f $H/mmproj.gguf ] && MMPROJ_ARG="--mmproj $H/mmproj.gguf"
# Supervised; llama-server's default log has timings only (no prompt text) - verified by the canary test.
nohup bash -c "while true; do $LS -m $H/model.gguf -ngl 99 -c 16384 --parallel 2 -fa auto $MMPROJ_ARG --host 127.0.0.1 --port 8080 --jinja --no-webui >> $H/llama.log 2>&1; sleep 5; done" > /dev/null 2>&1 &
nohup python3 $H/server.py > $H/proxy.log 2>&1 &
# Tunnel: retry until Cloudflare hands out a URL (quick tunnels occasionally fail to start).
: > $H/url
nohup bash -c "while true; do : > $H/tunnel.log; $H/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8000 >> $H/tunnel.log 2>&1; sleep 10; done" > /dev/null 2>&1 &
# Publish every new tunnel URL: to the boot log and as the instance label (read by the wake script via the Vast API).
publish() {
  echo "SHADOW_URL=$1"; echo "$1" > $H/url
  [ -n "${CONTAINER_API_KEY:-}" ] && curl -s -m 20 -X PUT "https://console.vast.ai/api/v0/instances/$CONTAINER_ID/" -H "Authorization: Bearer $CONTAINER_API_KEY" -H "Content-Type: application/json" -d "{\"label\":\"shadow $1\"}" > /dev/null
}
LAST=""
while true; do
  U=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' $H/tunnel.log 2>/dev/null | grep -v api.trycloudflare | tail -1)
  if [ -n "$U" ] && [ "$U" != "$LAST" ]; then LAST=$U; publish "$U"; fi
  E=$(grep -m1 -iE 'error|failed' $H/tunnel.log 2>/dev/null | cut -c1-160); [ -n "$E" ] && [ -z "$LAST" ] && echo "SHADOW_TUNNEL_ERR=$E"
  sleep 5
done &
