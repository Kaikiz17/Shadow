#!/usr/bin/env python3
"""Upload the exported browser model to a Hugging Face repo.

Usage:
  export HF_TOKEN=hf_...
  python3 training/upload_hf.py your-name/shadow-qwen2.5-0.5b

The token is read from HF_TOKEN and is never printed. This does not run
unless you set the token and pass a repo id.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BROWSER = ROOT / "outputs" / "browser"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: HF_TOKEN=... python3 training/upload_hf.py <user/repo>")
    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        raise SystemExit("Set HF_TOKEN. This script will not upload without it.")
    if not BROWSER.is_dir() or not any(BROWSER.rglob("*.onnx")):
        raise SystemExit(f"No ONNX export in {BROWSER}. Train and export first.")
    repo_id = sys.argv[1]
    from huggingface_hub import HfApi

    api = HfApi(token=token)
    api.create_repo(repo_id, repo_type="model", exist_ok=True, private=False)
    api.upload_folder(folder_path=str(BROWSER), repo_id=repo_id, repo_type="model")
    print(f"Uploaded {BROWSER} to https://huggingface.co/{repo_id}")
    print("Then set VITE_FINETUNED_REPO to that id in .github/workflows/pages.yml")
    print('and set ACTIVE_MODEL to "finetuned" in src/config.ts if the eval is better.')


if __name__ == "__main__":
    main()
