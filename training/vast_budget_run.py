#!/usr/bin/env python3
"""Rent one cheap Vast GPU for the second, smaller LoRA attempt, then destroy it.

The API key is read from VAST_API_KEY. This script never prints it.
Spend stops are live credit, not the hourly estimate: the first instance's
credit delta ran about 1.35x the GPU-rate estimate.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "training" / "outputs"
# Additional spend on this attempt. Total account spend must stay <= $1.50,
# and this attempt itself must stay <= $1.20. The live floor is the tighter one.
ADDITIONAL_CAP = 1.00
ABSOLUTE_CREDIT_FLOOR = 3.55  # $5.00 starting credit minus $1.45
ESTIMATE_CAP = 0.70
MAX_DPH = 0.25
IMAGE = "pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime"


def log(message: str) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"{stamp} {message}", flush=True)


def run(args: list[str], check: bool = True, timeout: int | None = None) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    if not env.get("VAST_API_KEY"):
        raise SystemExit("VAST_API_KEY is empty")
    result = subprocess.run(args, text=True, capture_output=True, env=env, timeout=timeout)
    redacted = result.stdout.replace(env["VAST_API_KEY"], "[redacted]")
    err = result.stderr.replace(env["VAST_API_KEY"], "[redacted]")
    if check and result.returncode != 0:
        log(f"command failed: {' '.join(args[:3])} exit {result.returncode}")
        sys.stderr.write(err[-2000:])
        sys.stderr.write(redacted[-2000:])
        raise SystemExit(result.returncode)
    result.stdout = redacted
    result.stderr = err
    return result


def parse_json(text: str):
    start_candidates = [i for i in (text.find("["), text.find("{")) if i >= 0]
    if not start_candidates:
        raise ValueError("no JSON in command output")
    blob = text[min(start_candidates):]
    try:
        return json.loads(blob)
    except json.JSONDecodeError:
        import ast
        return ast.literal_eval(blob)


def vast(*args: str, check: bool = True) -> str:
    result = run(["vastai", *args], check=check, timeout=180)
    return result.stdout


def choose_offer() -> dict:
    raw = vast("search", "offers", "reliability>0.97 num_gpus=1 gpu_ram>=12 direct_port_count>=1 disk_space>=40 rentable=true", "-o", "dph_total+", "--raw")
    data = parse_json(raw)
    if isinstance(data, dict):
        data = data.get("offers") or []
    picks = []
    for offer in data:
        name = str(offer.get("gpu_name") or "")
        if "3060" not in name and "3090" not in name:
            continue
        price = float(offer.get("dph_total") or 99)
        if price > MAX_DPH or price <= 0:
            continue
        geo = str(offer.get("geolocation") or "")
        china = 1 if geo.startswith("China") else 0
        laptop = 1 if "laptop" in name.lower() else 0
        picks.append((china, laptop, price, offer))
    if not picks:
        raise SystemExit(f"No RTX 3060/3090 at or under ${MAX_DPH}/hr. Stopping before any spend.")
    picks.sort(key=lambda item: (item[0], item[1], item[2]))
    offer = picks[0][3]
    log(
        f"offer {offer.get('id')} {offer.get('gpu_name')} ${float(offer.get('dph_total')):.4f}/hr "
        f"{offer.get('geolocation')} rel={offer.get('reliability')}"
    )
    return offer


def ssh_key() -> Path:
    key = Path.home() / ".ssh" / "id_ed25519"
    if not key.exists():
        key.parent.mkdir(mode=0o700, exist_ok=True)
        subprocess.run(["ssh-keygen", "-t", "ed25519", "-f", str(key), "-N", "", "-q"], check=True)
    return key


def attach_key(instance_id: str, key: Path) -> None:
    # `attach ssh` reads the pubkey file. `create ssh-key` stores the path string and does not.
    vast("attach", "ssh", instance_id, str(key) + ".pub", check=False)


def show(instance_id: str) -> dict:
    try:
        raw = vast("show", "instance", instance_id, "--raw", check=False)
        data = parse_json(raw)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def status_of(info: dict) -> str:
    return str(info.get("actual_status") or info.get("status") or info.get("cur_state") or "unknown")


def destroy(instance_id: str) -> None:
    log(f"destroy {instance_id}")
    vast("destroy", "instance", instance_id, "-y", check=False)


def over_budget(before: float | None, price: float, started: float, now: float) -> bool:
    estimated = price * max(0.0, now - started) / 3600
    if estimated > ESTIMATE_CAP:
        log(f"estimate ${estimated:.2f} exceeded ${ESTIMATE_CAP:.2f}")
        return True
    current = credit()
    if current is None:
        return False
    if current <= ABSOLUTE_CREDIT_FLOOR:
        log(f"credit {current:.4f} reached the floor {ABSOLUTE_CREDIT_FLOOR:.2f}")
        return True
    if before is not None and before - current >= ADDITIONAL_CAP:
        log(f"additional spend ${before - current:.4f} reached ${ADDITIONAL_CAP:.2f}")
        return True
    return False


def credit() -> float | None:
    try:
        data = parse_json(vast("show", "user", "--raw", check=False))
        return float(data.get("credit"))
    except Exception:
        return None


def main() -> None:
    resume = sys.argv[2] if len(sys.argv) == 3 and sys.argv[1] == "--resume" else ""
    OUT.mkdir(parents=True, exist_ok=True)
    if not resume:
        already = parse_json(vast("show", "instances", "--raw", check=False) or "[]")
        if isinstance(already, list) and already:
            raise SystemExit(f"Refusing to rent: {len(already)} instance(s) already running")
    before = credit()
    if before is not None and before <= ABSOLUTE_CREDIT_FLOOR + 0.15:
        raise SystemExit(f"Credit {before:.4f} is too close to the floor. Not renting.")
    key = ssh_key()
    if resume:
        instance_id = resume
        offer = {}
        for _ in range(8):
            offer = show(instance_id)
            if offer.get("gpu_name") or offer.get("id"):
                break
            time.sleep(5)
        if not offer.get("gpu_name") and not offer.get("id"):
            destroy(instance_id)
            raise SystemExit(f"Instance {instance_id} is not visible. Destroyed it rather than leaving it up.")
        log(f"resuming {instance_id}")
        price = float(offer.get("dph_total") or 0)
        started = float(offer.get("start_date") or time.time())
    else:
        offer = choose_offer()
        created = vast(
            "create",
            "instance",
            str(offer["id"]),
            "--image",
            IMAGE,
            "--disk",
            "40",
            "--ssh",
            "--direct",
            "--cancel-unavail",
            "--label",
            "shadow-train-2",
            "--onstart",
            str(ROOT / "training" / "onstart.sh"),
        )
        created_data = parse_json(created)
        instance_id = str(created_data.get("new_contract") or created_data.get("id") or "")
        if not instance_id:
            raise SystemExit("Instance id missing. No contract was recorded, so nothing will be left up.")
        log(f"instance {instance_id}")
        attach_key(instance_id, key)
        vast("reboot", "instance", instance_id, check=False)
        price = float(offer["dph_total"])
        started = time.time()
    result = "error"
    running_at = None
    info: dict = {}
    try:
        host = ""
        port = ""
        for _ in range(40):
            info = show(instance_id)
            state = status_of(info)
            host = str(info.get("ssh_host") or "")
            port = str(info.get("ssh_port") or "")
            log(f"status {state} ssh {host}:{port}")
            if state in {"exited", "offline", "error"}:
                result = state
                raise SystemExit(f"Instance entered {state}")
            if host and port:
                probe = subprocess.run(
                    ["ssh", "-i", str(key), "-p", port, "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=12", f"root@{host}", "echo SSH_OK"],
                    text=True,
                    capture_output=True,
                    timeout=30,
                )
                if probe.returncode == 0 and "SSH_OK" in probe.stdout:
                    running_at = time.time()
                    log("ssh ready")
                    break
            if over_budget(before, price, started, time.time()):
                result = "budget"
                raise SystemExit("Budget stop while waiting for SSH")
            time.sleep(15)
        else:
            result = "ssh-timeout"
            raise SystemExit("SSH did not become ready")
        ssh_base = [
            "ssh",
            "-i",
            str(key),
            "-p",
            port,
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            "ConnectTimeout=20",
            f"root@{host}",
        ]
        log("copy training files")
        upload = subprocess.run(
            ["tar", "-C", str(ROOT), "-czf", "-", "--exclude=training/outputs", "--exclude=training/attempts", "--exclude=training/remote_outputs", "--exclude=training/__pycache__", "training"],
            stdout=subprocess.PIPE,
            check=True,
        )
        remote = subprocess.run(
            [*ssh_base, "mkdir -p /workspace && tar -xzf - -C /workspace && test -f /workspace/training/train.py && touch /workspace/training/READY && echo READY_TOUCHED"],
            input=upload.stdout,
            text=False,
            capture_output=True,
            timeout=180,
        )
        if remote.returncode != 0 or b"READY_TOUCHED" not in remote.stdout:
            log(remote.stderr.decode("utf-8", "replace")[-500:])
            result = "copy-failed"
            raise SystemExit("Could not upload training files")
        log("training started")

        while True:
            elapsed_h = (time.time() - (running_at or started)) / 3600
            spent = price * elapsed_h
            if over_budget(before, price, running_at or started, time.time()):
                result = "budget"
                log(f"budget stop at estimated ${spent:.2f}")
                break
            probe = subprocess.run(
                [*ssh_base, "if test -f /workspace/training/outputs/DONE; then echo __SHADOW_DONE__; fi; if test -f /workspace/training/outputs/FAILED; then echo __SHADOW_FAILED__; fi; tail -n 3 /workspace/training/outputs/train.log 2>/dev/null || true"],
                text=True,
                capture_output=True,
                timeout=90,
            )
            text = (probe.stdout or "") + (probe.stderr or "")
            if "__SHADOW_DONE__" in text:
                result = "done"
                break
            if "__SHADOW_FAILED__" in text:
                result = "failed"
                break
            log(f"elapsed {elapsed_h * 60:.0f} min estimated ${spent:.2f}")
            time.sleep(60)
        log(f"result {result}")
        fetch = subprocess.run(
            [*ssh_base, "tar -C /workspace/training -czf - outputs"],
            capture_output=True,
            timeout=300,
        )
        if fetch.returncode == 0 and fetch.stdout:
            import tarfile
            import io
            with tarfile.open(fileobj=io.BytesIO(fetch.stdout), mode="r:gz") as archive:
                archive.extractall(OUT.parent)
    finally:
        destroy(instance_id)
        time.sleep(8)
        left = vast("show", "instances", "--raw", check=False).strip()
        log(f"instances_after {left[:300]}")
        after = credit()
        end = time.time()
        active = None
        gpu_csv = OUT / "gpu.csv"
        if gpu_csv.exists():
            active_sec = 0
            for line in gpu_csv.read_text(encoding="utf-8", errors="replace").splitlines():
                match = re.search(r"(\d+)\s*%", line)
                if match and int(match.group(1)) >= 15:
                    active_sec += 20
            active = active_sec / 60
        receipt = {
            "gpu": offer.get("gpu_name"),
            "location": offer.get("geolocation"),
            "dollars_per_hour": price,
            "instance_id": instance_id,
            "image": IMAGE,
            "started_at": datetime.fromtimestamp(started, timezone.utc).isoformat(),
            "running_at": datetime.fromtimestamp(running_at, timezone.utc).isoformat() if running_at else None,
            "ended_at": datetime.fromtimestamp(end, timezone.utc).isoformat(),
            "rental_minutes": round((end - (running_at or started)) / 60, 1),
            "active_gpu_minutes": None if active is None else round(active, 1),
            "estimated_cost": round(price * ((end - (running_at or started)) / 3600), 4),
            "credit_before": before,
            "credit_after": after,
            "credit_spent": None if before is None or after is None else round(before - after, 4),
            "result": result,
            "attempt": 2,
            "gpu_hour_met": bool(active is not None and active >= 60),
        }
        (OUT / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        log(json.dumps(receipt))
        if left not in {"[]", ""}:
            log("WARNING instance list was not empty")
    if result != "done":
        raise SystemExit(f"Training ended as {result}")


if __name__ == "__main__":
    main()
