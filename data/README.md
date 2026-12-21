# Data folders

- `raw/` (git-ignored): datasets as downloaded. See `DATA_MANIFEST.json` at the project root for source, licence and status of each.
- `processed/`: caches written by the pipeline (`model.pkl`, `reefs_v2.pkl`, `source_inventory.json`, `build_log.txt`).
- `bundle/`: what the browser reads. `model.json` plus flat little-endian float32 arrays; shapes are listed under `files` in `model.json`.

Rebuild everything with `scripts/build_model.sh`.
