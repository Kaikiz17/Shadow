#!/bin/bash
# Runs on the Vast instance. vast_run.sh copies this directory, then creates READY.
set -euo pipefail

LOG_DIR=/workspace/training/outputs
mkdir -p "$LOG_DIR"
exec > >(tee -a "$LOG_DIR/train.log") 2>&1

# One sample every 20s. Active time is samples whose GPU util is at least 15%.
(
  while true; do
    nvidia-smi --query-gpu=timestamp,utilization.gpu,memory.used,power.draw --format=csv,noheader >> "$LOG_DIR/gpu.csv" || true
    sleep 20
  done
) &
echo $! > "$LOG_DIR/gpu_watch.pid"

active_minutes() {
  python3 - <<'PY'
import re
from pathlib import Path
path = Path("/workspace/training/outputs/gpu.csv")
if not path.exists():
    print(0)
    raise SystemExit
active = 0
for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
    match = re.search(r"(\d+)\s*%", line)
    if match and int(match.group(1)) >= 15:
        active += 20
print(active // 60)
PY
}

echo "Shadow onstart waiting for /workspace/training/READY"
for _ in $(seq 1 180); do
  if [[ -f /workspace/training/READY ]]; then
    break
  fi
  sleep 10
done

if [[ ! -f /workspace/training/READY ]]; then
  echo "Timed out waiting for the training files."
  echo "FAILED $(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$LOG_DIR/FAILED"
  exit 1
fi

cd /workspace/training
if [[ -f /workspace/training/training/train.py ]]; then
  shopt -s dotglob
  mv /workspace/training/training/* /workspace/training/ || true
fi

python -m pip install --upgrade 'pip<25'
printf 'torch==2.4.0\nnumpy<2\n' > /tmp/constraints.txt
python -m pip install \
  'transformers==4.46.3' \
  'peft==0.13.2' \
  'datasets==3.1.0' \
  'accelerate==1.1.1' \
  'sentencepiece==0.2.0' \
  'protobuf==5.28.3' \
  'optimum==1.23.3' \
  'onnx==1.17.0' \
  'onnxruntime==1.20.1' \
  'safetensors==0.4.5' \
  'pyarrow==17.0.0' \
  -c /tmp/constraints.txt
python - << 'PY'
import torch
print("TORCH", torch.__version__, "CUDA", torch.cuda.is_available())
if not torch.cuda.is_available():
    raise SystemExit("CUDA torch is not available")
PY

set +e
python prepare_data.py --max-general 3000 --persona-repeat 2
prepare_status=$?
if [[ $prepare_status -ne 0 ]]; then
  echo "prepare_data failed"
  echo "FAILED prepare" > "$LOG_DIR/FAILED"
  exit "$prepare_status"
fi

# One epoch. A second epoch on the first attempt was where knowledge fell apart.
python train.py --epochs 1 --lr 0.00005
train_status=$?
if [[ $train_status -ne 0 ]]; then
  echo "FAILED train" > "$LOG_DIR/FAILED"
  exit "$train_status"
fi
echo "active_gpu_minutes=$(active_minutes) after_train"

python eval.py
eval_status=$?
if [[ $eval_status -ne 0 ]]; then
  echo "FAILED eval" > "$LOG_DIR/FAILED"
  exit "$eval_status"
fi

# Export only when the held-out scores beat the base model. A worse adapter
# should not spend another ten minutes on ONNX.
if python -c 'import json; raise SystemExit(0 if json.load(open("outputs/decision.json"))["switch"] else 1)'; then
  python merge_and_export.py
  export_status=$?
  if [[ $export_status -ne 0 ]]; then
    echo "FAILED export" > "$LOG_DIR/FAILED"
    exit "$export_status"
  fi
else
  echo "Keeping the base model. Skipping ONNX export."
fi
set -e

echo "active_gpu_minutes=$(active_minutes)" | tee "$LOG_DIR/active_minutes.txt"
echo "DONE $(date -u +%Y-%m-%dT%H:%M:%SZ)" | tee "$LOG_DIR/DONE"
kill "$(cat "$LOG_DIR/gpu_watch.pid")" >/dev/null 2>&1 || true
