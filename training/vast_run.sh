#!/usr/bin/env bash
# Rent one cheap Vast.ai GPU and fine-tune Shadow.
# Do not run this until VAST_API_KEY is set. It spends money.
#
#   export VAST_API_KEY=...
#   bash training/vast_run.sh
#
# Dry run (no API, no spend):
#   bash training/vast_run.sh --dry-run
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

KEEP=0
DRY=0
MAX_DOLLARS="0.80"
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --keep) KEEP=1 ;;
    --help|-h)
      echo "Usage: VAST_API_KEY=... bash training/vast_run.sh [--dry-run] [--keep]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg"
      exit 2
      ;;
  esac
done

IMAGE="pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"
QUERY='reliability>0.95 num_gpus=1 gpu_ram>=12 direct_port_count>=1 gpu_name in ["RTX 3060","RTX 3090","RTX 4090"]'

if [[ "$DRY" -eq 1 ]]; then
  echo "Dry run. No instance will be created."
  echo "Image: $IMAGE"
  echo "Disk: 60 GB"
  echo "Search: $QUERY"
  echo "Sort: dph_total+ (cheapest first), skip offers above \$${MAX_DOLLARS}/hr"
  echo "On success the script copies results to training/outputs and destroys the instance."
  echo "Pass --keep to leave it running."
  test -f training/train.py
  test -f training/onstart.sh
  test -f training/persona_prompt.txt
  test -f training/requirements.txt
  echo "Local training files are present."
  exit 0
fi

if [[ -z "${VAST_API_KEY:-}" ]]; then
  echo "Set VAST_API_KEY first. This script does not contain a key and will not start an instance without one."
  exit 1
fi

if ! command -v vastai >/dev/null 2>&1; then
  echo "Install the Vast CLI first: pip install vastai"
  exit 1
fi

if [[ -f "$HOME/.ssh/id_ed25519" ]]; then
  KEY="$HOME/.ssh/id_ed25519"
elif [[ -f "$HOME/.ssh/id_rsa" ]]; then
  KEY="$HOME/.ssh/id_rsa"
else
  echo "No SSH private key found. Create one with: ssh-keygen -t ed25519"
  exit 1
fi

echo "Registering ${KEY}.pub with Vast (safe to repeat)."
vastai create ssh-key "${KEY}.pub" || echo "SSH key registration returned an error; continuing if it is already on the account."

echo "Searching for a 3060, 3090, or 4090 under \$${MAX_DOLLARS}/hr."
SEARCH_JSON="$(vastai search offers "$QUERY" -o 'dph_total+' --raw)"
export SEARCH_JSON
OFFER_ID="$(
  python3 - "$MAX_DOLLARS" <<'PY'
import json, os, sys
cap = float(sys.argv[1])
raw = os.environ["SEARCH_JSON"]
start = min((i for i in (raw.find("["), raw.find("{")) if i >= 0), default=-1)
if start < 0:
    sys.stderr.write(raw[:2000])
    raise SystemExit("vastai search returned no JSON")
data = json.loads(raw[start:])
if isinstance(data, dict):
    data = data.get("offers") or data.get("results") or data.get("data") or []
picks = []
for offer in data:
    if not isinstance(offer, dict):
        continue
    price = float(offer.get("dph_total") or offer.get("dph") or 999)
    if price > cap:
        continue
    offer_id = offer.get("id") or offer.get("ask_contract_id")
    if offer_id:
        picks.append((price, str(offer_id), offer.get("gpu_name"), offer.get("reliability")))
if not picks:
    raise SystemExit(f"No offer at or under ${cap}/hr. Re-run later or edit MAX_DOLLARS in training/vast_run.sh.")
price, offer_id, gpu, reliability = picks[0]
print(f"{offer_id}\t{price}\t{gpu}\t{reliability}", file=sys.stderr)
print(offer_id)
PY
)"

echo "Selected offer ${OFFER_ID}."
mkdir -p "$ROOT/training/outputs"
python3 - "$OFFER_ID" <<'PY'
import json, os, sys
from datetime import datetime, timezone
path = os.path.join("training", "outputs", "launch.json")
payload = {
    "offer_id": sys.argv[1],
    "image": os.environ.get("SHADOW_IMAGE", ""),
    "started_at": datetime.now(timezone.utc).isoformat(),
}
# Filled again after the contract id is known.
json.dump(payload, open(path, "w"), indent=2)
print(path)
PY

CREATE_OUT="$(vastai create instance "$OFFER_ID" \
  --image "$IMAGE" \
  --disk 60 \
  --ssh --direct \
  --cancel-unavail \
  --label shadow-train \
  --onstart "$ROOT/training/onstart.sh")"
echo "$CREATE_OUT"
export CREATE_OUT
INSTANCE_ID="$(
  python3 - <<'PY'
import json, os, re
raw = os.environ["CREATE_OUT"]
start = raw.find("{")
if start >= 0:
    try:
        data = json.loads(raw[start:])
        value = data.get("new_contract") or data.get("id")
        if value:
            print(value)
            raise SystemExit
    except json.JSONDecodeError:
        pass
match = re.search(r"new_contract['\"]?\s*[:=]\s*['\"]?(\d+)", raw)
if not match:
    sys.stderr.write(raw)
    raise SystemExit("Could not read the new instance id.")
print(match.group(1))
PY
)"
echo "Instance ${INSTANCE_ID} created. Waiting until it is running."

STATUS=""
for _ in $(seq 1 60); do
  SHOW="$(vastai show instance "$INSTANCE_ID" --raw || true)"
  export SHOW
  STATUS="$(
    python3 - <<'PY'
import json, os
raw = os.environ.get("SHOW", "")
start = raw.find("{")
if start < 0:
    print("unknown")
    raise SystemExit
data = json.loads(raw[start:])
print(data.get("actual_status") or data.get("status") or data.get("cur_state") or "unknown")
PY
  )"
  echo "status=${STATUS}"
  case "$STATUS" in
    running) break ;;
    exited|offline|error)
      echo "Instance entered ${STATUS}. It is still billing for disk until you destroy it."
      echo "vastai destroy instance ${INSTANCE_ID}"
      echo "$SHOW"
      exit 1
      ;;
  esac
  sleep 20
done

if [[ "$STATUS" != "running" ]]; then
  echo "Instance did not reach running. Destroy it with: vastai destroy instance ${INSTANCE_ID}"
  exit 1
fi

SHOW="$(vastai show instance "$INSTANCE_ID" --raw)"
export SHOW
read -r SSH_HOST SSH_PORT < <(
  python3 - <<'PY'
import json, os
raw = os.environ["SHOW"]
data = json.loads(raw[raw.find("{"):])
host = data.get("ssh_host") or data.get("public_ipaddr") or ""
port = data.get("ssh_port") or data.get("machine_dir_ssh_port") or 22
print(host, port)
PY
)

if [[ -z "$SSH_HOST" ]]; then
  echo "No SSH host yet. Inspect the instance with: vastai show instance ${INSTANCE_ID} --raw"
  exit 1
fi

SSH=(ssh -i "$KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 "root@${SSH_HOST}")

echo "Copying training/ to the instance."
vastai copy -i "$KEY" "local:${ROOT}/training" "C.${INSTANCE_ID}:/workspace/training"
"${SSH[@]}" "mkdir -p /workspace/training/outputs && test -f /workspace/training/train.py"
"${SSH[@]}" "touch /workspace/training/READY"
echo "Training started. Polling for up to 4 hours."

RESULT=""
for _ in $(seq 1 480); do
  if "${SSH[@]}" "test -f /workspace/training/outputs/DONE"; then
    RESULT=done
    break
  fi
  if "${SSH[@]}" "test -f /workspace/training/outputs/FAILED"; then
    RESULT=failed
    break
  fi
  sleep 30
done

echo "Copying outputs back to ${ROOT}/training/outputs"
vastai copy -i "$KEY" "C.${INSTANCE_ID}:/workspace/training/outputs" "local:${ROOT}/training/outputs" || echo "Could not copy outputs. They are still on instance ${INSTANCE_ID}."

if [[ "$RESULT" == "done" ]]; then
  echo "Training finished. Results are in training/outputs."
  echo "Browser weights, if export succeeded: training/outputs/browser"
  echo "Next:"
  echo "  rm -rf public/models/finetuned && mkdir -p public/models/finetuned"
  echo "  cp -a training/outputs/browser/. public/models/finetuned/"
  echo '  # set ACTIVE_MODEL to "finetuned" in src/config.ts, then npm run build'
  if [[ "$KEEP" -eq 0 ]]; then
    vastai destroy instance "$INSTANCE_ID"
    echo "Destroyed instance ${INSTANCE_ID}."
  else
    echo "Left instance ${INSTANCE_ID} running. Destroy it with: vastai destroy instance ${INSTANCE_ID}"
  fi
else
  echo "Training did not finish (result=${RESULT:-timeout}). The instance is still up: ${INSTANCE_ID}"
  echo "Last log lines:"
  "${SSH[@]}" "tail -n 40 /workspace/training/outputs/train.log" || true
  echo "Destroy it when you are done: vastai destroy instance ${INSTANCE_ID}"
  exit 1
fi
