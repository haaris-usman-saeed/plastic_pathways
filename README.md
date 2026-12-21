# Plastic Pathways

Where river plastic drifts in the western North Atlantic, Gulf of Mexico and Caribbean. It shows when that plastic overlaps tracked sea turtles and coral reefs, and where a fixed budget would reduce that overlap most.

This is a research model built on real datasets with documented assumptions. It is not a forecast. See [MODEL_CARD.md](MODEL_CARD.md), [DATA_MANIFEST.json](DATA_MANIFEST.json) and [BUILD_STATUS.md](BUILD_STATUS.md).

## Run it

```bash
.venv/bin/python serve.py
```

Then open http://127.0.0.1:5173. The server serves the page and solves plans live with scipy HiGHS. You can pass a different port as the first argument.

Without the optimiser, any static server works, for example `python3 -m http.server 5173`. The Plan view then falls back to the plans precomputed by the pipeline.

## Rebuild the model

```bash
scripts/build_model.sh          # full run: 48 particles per cohort, then the tests
scripts/build_model.sh --quick  # 16 particles per cohort
```

Raw data live in `data/raw/` (git-ignored); see the manifest for sources. The pipeline writes `data/processed/` (caches and log) and `data/bundle/` (what the browser reads).

Setting up the Python environment, if `.venv` is missing:

```bash
uv venv .venv && uv pip install --python .venv numpy scipy pytest
```

## Layout

| Path | What |
|---|---|
| `backend/pathways/` | Modules 1–8: `emissions`, `currents`, `transport`, `wildlife`, `reefs`, `exposure`, `attribution`, `optimize`, `validation`; `pipeline.py` runs them all |
| `tests/` | 54 tests of the modules' invariants |
| `serve.py` | Static files plus `/api/optimize`, `/api/pareto`, `/api/health` (binds 127.0.0.1) |
| `src/` | The interface: plain ES modules, no build step |
| `vendor/` | d3, topojson-client, display coastlines, fonts |

## Views

- **Pathways:** monthly plastic afloat, OSCAR currents, modelled drift tracks, river outlets, reefs and turtle habitat use. Click a source to follow it.
- **Exposure:** per receptor, the year of exposure with critical windows. Periods without tracking data are hatched rather than shown as zero. Also shows the time from river to overlap.
- **Sources:** which rivers, months and countries account for a receptor's modelled exposure.
- **Plan:** objective, budget and constraints. Compares the plan with mass-first and conventional rules, shows the plan's calendar and the turtles-versus-reefs trade-off, and re-runs the plan under other assumptions. The map has a swipe comparison between no action and the plan.
- **Evidence:** what each input is, the checks that were run, and the checks that were not.

## Explore the Earth

The rotating globe is a navigation view, not a global simulation. Click inside the outlined model
domain (or press `0`) to fly to the regional atlas. Switch between Globe, World (Equal Earth) and
Region without leaving the current view. Map settings includes region shortcuts and search, an
overview globe, five basemaps and independent colour and font choices. Layers can be toggled and
faded. Plan supports swipe, linked baseline/plan and baseline/prevented comparisons.

The Globe and World views include selected UNESCO coral sites and NOAA-sourced schematic marine
migration corridors, plus schematic currents and illustrative plastic drift around the five
subtropical gyres. Find sources and toggles under Layers. Global paths are reference geography,
not measured tracks, velocity fields or inputs to the regional model. The regional view keeps
the calculated plastic trajectories and OSCAR current tracer layer.

The timeline marks months overlapping critical windows. The exposure card separates dates of
encounter from source emission months using the same model bundle; offshore drift and
co-occurrence are outputs of the model, not observed animal impacts.

## Keyboard

- When the map has focus, `+` and `-` zoom, the arrow keys pan and `0` enters the modelled region, and `G` returns to the globe overview.
- The months are a radio group: use the arrow keys.
- The comparison divider moves with the left and right arrow keys.
