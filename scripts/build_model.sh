#!/usr/bin/env bash
# Rebuild the model bundle from data/raw, run the tests, and print where to look.
# Usage: scripts/build_model.sh [--quick]
set -euo pipefail
cd "$(dirname "$0")/.."
PY=.venv/bin/python
if [ ! -x "$PY" ]; then
  echo "No .venv found. Create it with: uv venv .venv && uv pip install --python .venv numpy scipy pytest" >&2
  exit 1
fi
(cd backend && "../$PY" -m pathways.pipeline "$@")
"$PY" -m pytest -q tests
echo "Bundle: data/bundle/model.json  Log: data/processed/build_log.txt"
echo "Serve:  $PY serve.py   then open http://127.0.0.1:5173"
