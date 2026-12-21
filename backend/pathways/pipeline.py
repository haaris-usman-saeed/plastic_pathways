"""End-to-end build: Modules 1-8 -> data/processed (cache) and data/bundle (frontend).

Run:  .venv/bin/python -m pathways.pipeline      (from backend/, or via scripts/build_model.sh)
"""
from __future__ import annotations

import json
import pickle
import time
from dataclasses import replace
from pathlib import Path

import numpy as np

from . import config as C
from .attribution import country_matrix, ecological_shares, geographic_attribution
from .currents import load_oscar
from .emissions import build_inventory, inventory_records
from .exposure import calendar_wrap, compute_exposure, critical_windows, known_calendar, mean_lag
from .grid import land_mask, ocean_grid
from .optimize import (evaluate, group_weights, largest_emitters_first, leverage, make_problem,
                       mass_first_range, pareto, proportional, solve)
from .reefs import build_reefs
from .transport import STATUS_NAMES, make_cohorts, mass_report, run_transport
from .validation import decision_stability, scenario_benchmark, tensor_convergence
from .wildlife import annual_mean_H, build_populations

LOG = []


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    LOG.append(line)


def _cached(name, fn):
    p = C.PROCESSED / f"{name}.pkl"
    if p.exists():
        return pickle.load(open(p, "rb"))
    v = fn()
    pickle.dump(v, open(p, "wb"))
    return v


def _f32(path: Path, arr):
    np.asarray(arr, dtype=np.float32).tofile(path)
    return dict(file=path.name, dtype="float32", shape=list(np.shape(arr)))


def _clean(o):
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items() if not isinstance(v, np.ndarray) or v.size < 5000}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, np.ndarray):
        return _clean(o.tolist())
    if isinstance(o, (np.floating, float)):
        return None if not np.isfinite(o) else float(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    return o


def build(quick=False):
    C.PROCESSED.mkdir(parents=True, exist_ok=True)
    C.BUNDLE.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    ecfg, ocfg, rcfg = C.EmissionConfig(n_sources=30), C.OptimizationConfig(), C.ReceptorConfig()
    tcfg = C.TransportConfig(particles_per_cohort=16 if quick else 48)
    grid, land = ocean_grid(), land_mask()
    log(f"grid {grid.nx}x{grid.ny} @ {grid.res} deg; land raster {land.land.shape}")

    # ---- Module 1
    sources, emeta = build_inventory(ecfg, tcfg)
    cohorts = make_cohorts(sources)
    E = cohorts.mass.copy()
    log(f"M1 sources={len(sources)} total={E.sum():.0f} t/yr coverage domain={emeta['coverage_of_domain']:.3f}")
    s_hyp, _ = build_inventory(C.EmissionConfig(n_sources=30, lam=0.6, beta=1.0, discharge_source="hypothetical_seasonal"), tcfg)
    E_hyp = make_cohorts(s_hyp).mass

    # ---- Module 2
    field = load_oscar()
    tr = run_transport(cohorts, field, land, grid, tcfg)
    mrep = mass_report(tr, cohorts)
    log(f"M2 reference transport: {tr.stats['final_fate']} mass_ok={mrep['passes']} filled_share={tr.filled_time_share:.3f}")
    scen_tr = {}
    for name, cfg_, fld in [("K_low_1", replace(tcfg, diffusivity_m2s=1.0, scenario_id="K_low_1"), field),
                            ("K_high_100", replace(tcfg, diffusivity_m2s=100.0, scenario_id="K_high_100"), field),
                            ("time_mean_currents", replace(tcfg, scenario_id="time_mean_currents", time_mean_currents=True), field.time_mean()),
                            ("seed_2", replace(tcfg, seed=tcfg.seed + 1, scenario_id="seed_2"), field)]:
        scen_tr[name] = run_transport(cohorts, fld, land, grid, cfg_)
        log(f"   scenario {name}: {scen_tr[name].stats['final_fate']}")
    tr_dt = run_transport(cohorts, field, land, grid, replace(tcfg, dt_hours=1.0, scenario_id="dt_1h"))
    conv_dt = tensor_convergence(tr, tr_dt, grid, tcfg.horizon_days)
    conv_seed = tensor_convergence(tr, scen_tr["seed_2"], grid, tcfg.horizon_days)
    log(f"   dt convergence {conv_dt}")

    # ---- Modules 3, 4
    pops, wlog = build_populations(grid, rcfg)
    reefs, rlog = _cached("reefs_v2", lambda: build_reefs(grid, rcfg))
    log(f"M3 populations {[(p.receptor_id, p.n_individuals, p.eligible) for p in pops]}; M4 reef receptors {len(reefs)}")

    # ---- Module 5
    em = compute_exposure(tr, grid, pops, reefs)
    recs = em.receptors
    R = len(recs)
    ccw, Z = critical_windows(em, E, ocfg.ccw_percentile, sources, cohorts)
    log(f"M5 receptors={R}; L nonzero receptors={int((np.nansum(em.L, 0) > 0).sum())}")
    # scenario exposure matrices
    L_scen = {"reference": em.L}
    for name, t_ in scen_tr.items():
        L_scen[name] = compute_exposure(t_, grid, pops, reefs).L
    L_scen["migration_minus14d"] = compute_exposure(tr, grid, pops, reefs, shift_days=-14).L
    L_scen["migration_plus14d"] = compute_exposure(tr, grid, pops, reefs, shift_days=14).L
    L_nonseasonal = compute_exposure(tr, grid, pops, reefs, H_override={p.receptor_id: annual_mean_H(p) for p in pops}).L
    # wildlife bootstrap (individual resampling) -> per-receptor range of baseline exposure
    boot = {}
    eligible = [p for p in pops if p.eligible]
    for pi_, p in enumerate(eligible):
        vals = []
        for b in range(p.H_boot.shape[0]):
            Lb = compute_exposure(tr, grid, [p], [], H_override={p.receptor_id: p.H_boot[b]}).L[:, 0]
            vals.append(float(E @ np.nan_to_num(Lb)))
        boot[p.receptor_id] = dict(p05=float(np.percentile(vals, 5)), p50=float(np.percentile(vals, 50)),
                                   p95=float(np.percentile(vals, 95)), n=len(vals))

    # ---- Module 6
    Rabs, Ashare = ecological_shares(E, em.L)
    countries, G, Gn = country_matrix(E, em.L, cohorts, sources)
    gm, gc, gs, gv = geographic_attribution(tr, E, grid, cohorts, len(sources), em.year_days)

    # ---- Module 7
    P = make_problem(E, em.L, recs, cohorts, sources, ocfg)
    use = np.array([r.kind in ("habitat_use", "footprint") for r in recs])
    max_budget = float(sum(s * c for s, c in ocfg.tiers) * E.sum())
    default_budget = round(0.15 * max_budget, -1)
    budgets = sorted(set([0.0, default_budget] + list(np.round(np.linspace(0.025, 1.0, 16) * max_budget, -1))))
    plans = {}
    for b in budgets:
        for mode, lam in [("mass", 0.5), ("wildlife", 1.0), ("reef", 0.0), ("maxmin", 0.5)] + \
                         [("balanced", float(l)) for l in np.round(np.linspace(0, 1, 11), 2)]:
            r = solve(P, mode, b, lam)
            plans[f"{mode}|{lam:.1f}|{b:.0f}"] = r["y"] if r["feasible"] else None
    bench = {}
    m_opt, m_best, m_worst = mass_first_range(P, default_budget)
    bench["mass_first"] = m_opt
    bench["mass_first_best_ecology"] = m_best
    bench["mass_first_worst_ecology"] = m_worst
    for mode, lam in [("wildlife", 1.0), ("reef", 0.0), ("balanced", 0.5), ("maxmin", 0.5)]:
        bench[mode] = solve(P, mode, default_budget, lam)
    bench["largest_emitters_heuristic"] = evaluate(P, largest_emitters_first(P, default_budget))
    bench["proportional"] = evaluate(P, proportional(P, default_budget))
    bench["none"] = evaluate(P, np.zeros(len(E)))
    front = pareto(P, default_budget)
    robust_scen = [(np.nan_to_num(L[:, use]), E @ np.nan_to_num(L[:, use])) for L in L_scen.values()]
    bench["robust_worst_case"] = solve(P, "worst", default_budget, 0.5, scenarios=robust_scen)
    log(f"M7 default budget {default_budget}: balanced J={bench['balanced']['J_balanced']:.3f} "
        f"mass-first J={m_opt['J_balanced']:.3f} [{m_worst['J_balanced']:.3f},{m_best['J_balanced']:.3f}]")

    # ---- Module 8
    Lu = {k: np.nan_to_num(v[:, use]) for k, v in L_scen.items()}
    sbench = scenario_benchmark(P, Lu, default_budget)
    stab = decision_stability(P, Lu, default_budget)
    # ablations: plans built from reduced models, all evaluated on the full reference
    abl = []
    Pref = P
    for name, Lm, note in [
        ("A_mass_only", None, "maximise prevented mass (exact LP)"),
        ("B_nonseasonal_habitat", np.nan_to_num(L_nonseasonal[:, use]), "annual-mean habitat use replaces monthly"),
        ("D_time_mean_currents", Lu["time_mean_currents"], "annual-mean OSCAR field replaces 5-day fields"),
        ("E_wildlife_only", None, "wildlife objective only (no reefs)"),
        ("F_full", None, "full model, balanced 50/50")]:
        if name == "A_mass_only":
            y = solve(Pref, "mass", default_budget)["y"]
        elif name == "E_wildlife_only":
            y = solve(Pref, "wildlife", default_budget, 1.0)["y"]
        elif name == "F_full":
            y = solve(Pref, "balanced", default_budget, 0.5)["y"]
        else:
            Pm = replace(Pref, L=Lm, B=E @ Lm, evaluable=(E @ Lm) > 0)
            y = solve(Pm, "balanced", default_budget, 0.5)["y"]
        ev = evaluate(Pref, y, 0.5)
        abl.append(dict(model=name, note=note, J_balanced=ev["J_balanced"], J_wildlife=ev["J_wildlife"],
                        J_reef=ev["J_reef"], prevented_tonnes=ev["prevented_tonnes"]))
    abl.append(dict(model="C_constant_emissions", note="not applicable: the reference already uses constant "
                    "daily emissions because no discharge data were acquired", J_balanced=None))
    # seasonal-emission sensitivity (hypothetical discharge profile)
    hyp = evaluate(Pref, solve(replace(Pref, E=E_hyp, B=E_hyp @ Pref.L, evaluable=(E_hyp @ Pref.L) > 0),
                               "balanced", default_budget)["y"], 0.5)

    # ---- persist model cache for the API
    cache = dict(E=E, L=em.L, use=use, receptors=recs, cohorts=cohorts, sources=sources, ocfg=ocfg,
                 default_budget=default_budget, max_budget=max_budget, L_scen=L_scen)
    pickle.dump(cache, open(C.PROCESSED / "model.pkl", "wb"))

    # ---- bundle
    export_bundle(grid, sources, emeta, cohorts, E, tr, mrep, em, ccw, Z, pops, reefs, wlog, rlog, Rabs, Ashare,
                  countries, G, Gn, (gm, gc, gs, gv), P, plans, budgets, bench, front, sbench, stab, abl, hyp,
                  conv_dt, conv_seed, scen_tr, L_scen, boot, field, default_budget, max_budget, use, ocfg, tcfg, rcfg)
    log(f"done in {time.time() - t0:.0f}s")
    (C.PROCESSED / "build_log.txt").write_text("\n".join(LOG))


def export_bundle(grid, sources, emeta, cohorts, E, tr, mrep, em, ccw, Z, pops, reefs, wlog, rlog, Rabs, Ashare,
                  countries, G, Gn, geo, P, plans, budgets, bench, front, sbench, stab, abl, hyp,
                  conv_dt, conv_seed, scen_tr, L_scen, boot, field, default_budget, max_budget, use, ocfg, tcfg, rcfg):
    B = C.BUNDLE
    files = {}
    Q, R = em.L.shape
    Y = em.year_days
    # gridded fields
    wet = grid.wet_fraction.ravel()
    files["wet"] = _f32(B / "wet.f32", wet)
    files["ocean_area"] = _f32(B / "ocean_area.f32", np.maximum(grid.ocean_area_km2.ravel(), 0.05 * grid.area_km2.ravel()))
    # per-cohort annual-mean occupancy G_q[c] (fraction of cohort, mean over the calendar year)
    key = tr.T_q.astype(np.int64) * grid.n_cells + tr.T_c
    uk, inv = np.unique(key, return_inverse=True)
    occ = np.bincount(inv, weights=tr.T_f) / Y
    files["occ_q"] = _f32(B / "occ_q.f32", (uk // grid.n_cells).astype(np.float32))
    files["occ_c"] = _f32(B / "occ_c.f32", (uk % grid.n_cells).astype(np.float32))
    files["occ_v"] = _f32(B / "occ_v.f32", occ)
    # monthly baseline floating mass per cell, by source (sparse) -> maps & geographic attribution
    gm, gc, gs, gv = geo
    files["geo_m"] = _f32(B / "geo_m.f32", gm)
    files["geo_c"] = _f32(B / "geo_c.f32", gc)
    files["geo_s"] = _f32(B / "geo_s.f32", gs)
    files["geo_v"] = _f32(B / "geo_v.f32", gv)
    # habitat use H (12 x cells) per eligible population, NaN month = unknown
    elig = [p for p in pops if p.eligible]
    files["H"] = _f32(B / "H.f32", np.stack([p.H for p in elig]) if elig else np.zeros((0, 12, grid.n_cells)))
    # exposure X on the recurring calendar, 5-day bins, per tonne emitted
    Xc = calendar_wrap(em.X, Y)
    nb = int(np.ceil(Y / 5))
    Xb = np.zeros((Q, R, nb))
    for k in range(nb):
        Xb[:, :, k] = Xc[:, :, k * 5:(k + 1) * 5].sum(2)
    files["X5"] = _f32(B / "X5.f32", Xb)
    files["L"] = _f32(B / "L.f32", np.nan_to_num(em.L))
    files["lag_q"] = _f32(B / "lag_q.f32", em.lag_hist_q)
    # tracks: daily positions of sampled particles (NaN when not floating)
    files["tracks"] = _f32(B / "tracks.f32", tr.tracks)
    # monthly-mean OSCAR currents on a 1 deg display grid (every 3rd third-degree point)
    from .exposure import month_index_of_days
    mon_of_snap = month_index_of_days(367)[np.clip(field.t_days.astype(int), 0, 366)]
    sub = (slice(None), slice(0, None, 3), slice(0, None, 3))
    um = np.zeros((12,) + field.u[sub].shape[1:])
    vm = np.zeros_like(um)
    for m in range(12):
        k = mon_of_snap == m
        um[m] = field.u[sub][k].mean(0) if k.any() else np.nan
        vm[m] = field.v[sub][k].mean(0) if k.any() else np.nan
    files["cur_u"] = _f32(B / "cur_u.f32", um)
    files["cur_v"] = _f32(B / "cur_v.f32", vm)
    files["cur_filled"] = _f32(B / "cur_filled.f32", field.filled[::3, ::3].astype(np.float32))
    cur_meta = dict(lon0=float(field.lon[0]), lat0=float(field.lat[0]), dlon=float(field.lon[3] - field.lon[0]),
                    dlat=float(field.lat[3] - field.lat[0]), nx=int(um.shape[2]), ny=int(um.shape[1]))
    # plans: allocation vectors for the precomputed grid (fallback when the API is offline)
    pk = [k for k, v in plans.items() if v is not None]
    files["plans"] = _f32(B / "plans.f32", np.stack([plans[k] for k in pk]))
    kn = known_calendar(em)

    def plan_summary(r):
        if r is None:
            return None
        d = {k: v for k, v in r.items() if k not in ("y_tiers",)}
        d["y"] = np.asarray(r["y"]).tolist() if "y" in r else None
        d["receptor_reduction"] = np.asarray(r["receptor_reduction"]).tolist() if "receptor_reduction" in r else None
        return _clean(d)

    lags = {}
    for ri, rec in enumerate(em.receptors):
        lags[rec.receptor_id] = mean_lag(em, E, ri)
    srcs = [dict(source_id=s.source_id, name=s.source_name, country=s.country, lat=s.latitude, lon=s.longitude,
                 release_lat=s.release_lat, release_lon=s.release_lon, snap_km=s.snap_km,
                 annual_t=s.annual_emission_tonnes, monthly_t=s.monthly_emission_tonnes, flags=s.flags)
            for s in sources]
    receptors_out = []
    eligible_ids = [p.receptor_id for p in elig]
    for ri, rec in enumerate(em.receptors):
        d = dict(id=rec.receptor_id, name=rec.name, group=rec.group, kind=rec.kind, units_L=rec.units_L,
                 units_R=rec.units_R, area_km2=rec.area_km2, meta=rec.meta,
                 baseline_R=float(np.nansum(Rabs[:, ri])), in_objective=bool(use[ri]),
                 coverage=float(np.nanmean(em.coverage[:, ri])) if np.isfinite(em.coverage[:, ri]).any() else None,
                 known_days=int(kn[ri].sum()),
                 ccw=_clean({k: v for k, v in ccw[rec.receptor_id].items() if k not in ("series", "known")}),
                 lag=_clean(lags[rec.receptor_id]),
                 arrival_t=float(np.nansum(E * np.nan_to_num(em.arrival_frac[:, ri]))) if rec.group == "reef" else None,
                 bootstrap=boot.get(rec.receptor_id))
        if rec.group == "reef":
            reef = reefs[ri - len(eligible_ids)]
            d["cells"] = reef.cells.tolist()
            d["F"] = np.round(reef.F_cells, 5).tolist()
            d["outline"] = reef.outline if reef.kind == "footprint" else []
        receptors_out.append(d)
    pops_out = [dict(id=p.receptor_id, species=p.species, population=p.population_id, life_stage=p.life_stage,
                     n_individuals=p.n_individuals, months=p.n_individuals_month.tolist(), years=p.years,
                     tracked_days=p.tracked_days, land_share=p.land_share, eligible=p.eligible, flags=p.flags,
                     source=p.source_dataset, provenance=p.provenance) for p in pops]
    scen_fates = {k: v.stats["final_fate"] for k, v in scen_tr.items()}
    scen_fates["reference"] = tr.stats["final_fate"]
    Bscen = {k: (E @ np.nan_to_num(v)).tolist() for k, v in L_scen.items()}
    model = dict(
        schema_version=C.SCHEMA_VERSION,
        evidence_level="hybrid demonstration (real-input model with documented assumptions)",
        domain=C.DOMAIN, grid=dict(lon0=grid.lon0, lat0=grid.lat0, res=grid.res, nx=grid.nx, ny=grid.ny),
        calendar=dict(year=C.REFERENCE_YEAR, year_days=Y, n_days=em.n_days, bin_days=5, n_bins=nb,
                      recurring_year=True),
        files=files, currents_display=cur_meta,
        sources=srcs, emissions_meta=emeta,
        cohorts=dict(source_index=cohorts.source_index.tolist(), month=cohorts.month.tolist(), E=E.tolist()),
        receptors=receptors_out, populations=pops_out, wildlife_log=_clean(wlog), reef_log=_clean(rlog),
        Z=_clean(Z), ccw_series_known=_clean(kn),
        attribution=dict(countries=countries, G=_clean(G), Gn=_clean(Gn)),
        transport=dict(config=C.as_dict(tcfg), stats=tr.stats, mass_report=mrep,
                       filled_velocity_time_share=tr.filled_time_share,
                       missing_velocity_steps=tr.missing_velocity_steps,
                       track_meta=tr.track_meta.tolist(), track_status=tr.track_status.tolist(),
                       horizon_days=tcfg.horizon_days, scenario_final_fates=scen_fates,
                       current_provenance=field.provenance, filled_cells=int(field.filled.sum()),
                       fate_by_source={s.source_id: _clean(tr.fate[cohorts.source_index == i, -1, :].mean(0)) for i, s in enumerate(sources)}),
        optimization=dict(config=_clean(C.as_dict(ocfg)), default_budget=default_budget, max_budget=max_budget,
                          budgets=budgets, plan_keys=pk, objective_receptors=P.receptor_ids,
                          objective_groups=P.groups.tolist(), B=P.B.tolist(),
                          benchmarks={k: plan_summary(v) for k, v in bench.items()},
                          pareto=_clean([{k: v for k, v in p.items()} for p in front]),
                          hypothetical_seasonal_emissions_plan=_clean({k: v for k, v in hyp.items() if k != "y"})),
        validation=dict(dt_convergence=conv_dt, seed_variation=conv_seed, scenario_benchmark=_clean(sbench),
                        decision_stability=_clean(stab), ablation=_clean(abl), scenario_baselines=_clean(Bscen),
                        drifter_validation="not evaluated: NOAA GDP ERDDAP (osmc.noaa.gov -> erddap.aoml.noaa.gov) "
                                           "returned HTTP 302/400 with empty bodies on 2026-12-21",
                        plastic_observation_validation="not evaluated: no compatible floating-macroplastic "
                                                       "observations acquired (microplastic counts are not comparable)",
                        wildlife_holdout="not evaluated: too few individuals per population (3-13) for a grouped "
                                         "held-out split; individual bootstrap reported instead"),
        receptor_config=C.as_dict(rcfg),
    )
    (B / "model.json").write_text(json.dumps(_clean(model), separators=(",", ":")))
    inv = inventory_records(sources, emeta)
    (C.PROCESSED / "source_inventory.json").write_text(json.dumps(dict(meta=emeta, sources=inv), indent=1))


if __name__ == "__main__":
    import sys
    build(quick="--quick" in sys.argv)
