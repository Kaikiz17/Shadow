# Training operator notes

The full write-up is the repo README. On a machine that already has the files:

```bash
export VAST_API_KEY=your_key_here
bash training/vast_run.sh
```

Dry run, no API call and no charge:

```bash
bash training/vast_run.sh --dry-run
```

Local pieces, without a GPU:

```bash
python3 training/prepare_data.py --local-only
python3 training/train.py --dry-run
python3 training/tests/test_training.py
```

`prepare_data.py` without `--local-only` downloads `HuggingFaceTB/smol-smoltalk` (Apache-2.0). The Vast `onstart.sh` does that on the instance.

Outputs land in `training/outputs/`:

- `lora/` adapter
- `eval_results.json` and `eval_results.md`
- `browser/` ready to copy to `public/models/finetuned/`
- `train.log`, `DONE` or `FAILED`, `launch.json`
