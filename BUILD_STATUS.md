# Build status (2026-12-21)

## Working

| Part | State | Checked by |
|---|---|---|
| M1 emissions | Done | `tests/test_m1_emissions.py` (20 tests, parametrised) |
| M2 transport | Done | `tests/test_m2_transport.py` (11 tests); mass balance on every pipeline run |
| M3 habitat use | Done (OBIS Bonaire) | `tests/test_m3_m4_receptors.py` (8 tests) |
| M4 reefs | Done (UNEP-WCMC v4.1) | `tests/test_m3_m4_receptors.py` (8 tests) |
| M5 exposure and CCW | Done | `tests/test_m5_m8_decision.py` |
| M6 attribution | Done | `tests/test_m5_m8_decision.py` (15 tests across M5–M7; includes the spec's worked example) |
| M7 optimisation | Done: mass, turtles, reefs, balanced, max–min, robust worst-case and expected, Pareto, benchmarks | `tests/test_m5_m8_decision.py` (includes the spec's three-cohort example) |
| M8 uncertainty | Done: dt, seed, 7 scenarios, ablations A/B/D/E/F, decision stability, bootstrap | Values in `data/bundle/model.json` → `validation` |
| Live optimiser API | `serve.py`: `POST /api/optimize`, `POST /api/pareto`, `GET /api/health` | Checked in the browser: every mode and constraint returns a new optimal plan in about 20 ms |
| Offline fallback | 255 plans precomputed (18 budgets × 15 objective settings, feasible ones stored) | Checked: the balanced plan at the default budget matches live solving exactly |
| Frontend | Five views: Pathways, Exposure, Sources, Plan, Evidence | Checked in the browser at desktop size and 375 px mobile; no console errors besides a favicon 404 on earlier loads, since fixed |

**Test result:** `.venv/bin/python -m pytest -q tests` reports 54 passed in 2.7 s.

**Pipeline:** `scripts/build_model.sh` completes in about 21 s with the reef raster cached, and about 160 s without it.

## Not done or partial

- **Drifter validation:** not evaluated. The NOAA GDP server returned empty responses.
- **Plastic-observation validation:** not evaluated.
- **Held-out wildlife validation:** not evaluated. There are too few individuals.
- **Mansfield (Dryad) tracks:** not ingested because access was refused. The loader is ready for manually placed files.
- **GloFAS discharge:** not acquired. Seasonal emissions run only as a labelled hypothetical sensitivity case.
- **Country-budget and minimum-group-benefit constraints:** implemented in the API, but not exposed in the interface.
- **Robust worst-case and expected objectives:** available through the API (`mode: "worst"` or `"expected"`), but not exposed as interface buttons. The interface shows the fixed-plan scenario table instead.
- **WDPA protected areas:** not ingested.

## Evidence levels used in the interface

- **Real input:** currents, reefs, turtle telemetry, coastline.
- **Real input, modelled:** emissions (a model output itself), transport.
- **Hypothetical:** emission timing, costs, preventable fraction.
- **Synthetic:** only inside tests (`currents.synthetic_field`, analytic fixtures). Nothing synthetic reaches the bundle.
