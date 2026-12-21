"""Module 8 - uncertainty, validation and scientific-integrity helpers.

Numerical checks run here and in tests/. Empirical checks run only when compatible independent
data were acquired; otherwise the result is the string "not evaluated" with the reason.
"""
from __future__ import annotations

import numpy as np

from .optimize import evaluate, solve


def tensor_convergence(tr_a, tr_b, grid, horizon_days):
    """Compare time-integrated cohort density fields of two runs (e.g. dt or particle count).

    Returns the mean total-variation distance between per-cohort occupancy distributions
    (0 = identical, 1 = disjoint) and the difference in mean beached fraction.
    """
    def occ(tr):
        Q = tr.fate.shape[0]
        M = np.zeros((Q, grid.n_cells))
        np.add.at(M, (tr.T_q, tr.T_c), tr.T_f)
        s = M.sum(1, keepdims=True)
        return np.where(s > 0, M / np.maximum(s, 1e-300), 0.0), s.ravel()
    A, sa = occ(tr_a)
    B, sb = occ(tr_b)
    ok = (sa > 0) & (sb > 0)
    tv = 0.5 * np.abs(A[ok] - B[ok]).sum(1)
    return dict(mean_total_variation=float(tv.mean()), median_total_variation=float(np.median(tv)),
                beached_a=float(tr_a.fate[:, -1, 2].mean()), beached_b=float(tr_b.fate[:, -1, 2].mean()),
                floating_days_a=float(sa.mean()), floating_days_b=float(sb.mean()))


def scenario_benchmark(P_ref, L_scen, budget, lam=0.5):
    """Fixed plans (optimised once on the reference) evaluated under each scenario's L.

    Each scenario keeps its own fixed baseline denominator B_omega = E L_omega.
    """
    eco = solve(P_ref, "balanced", budget, lam)
    mass = solve(P_ref, "mass", budget, lam)
    rows = []
    for name, L in L_scen.items():
        B = P_ref.E @ L
        e = evaluate(P_ref, eco["y"], lam, L=L, B=B)
        m = evaluate(P_ref, mass["y"], lam, L=L, B=B)
        rows.append(dict(scenario=name, mass_first=m["J_balanced"], ecology_aware=e["J_balanced"],
                         improvement_pp=100 * (e["J_balanced"] - m["J_balanced"]),
                         mass_prevented_eco=e["prevented_tonnes"], mass_prevented_mass=m["prevented_tonnes"]))
    imp = np.array([r["improvement_pp"] for r in rows])
    return dict(rows=rows, mean_pp=float(imp.mean()), median_pp=float(np.median(imp)),
                worst_pp=float(imp.min()), n_better=int((imp > 0).sum()), n=len(rows),
                note="Plans optimised once on the reference scenario, then held fixed.")


def decision_stability(P_ref, L_scen, budget, lam=0.5, delta_t=1.0):
    """Selection frequency of each cohort across scenario-specific optimal schedules."""
    Ys = []
    for name, L in L_scen.items():
        from dataclasses import replace
        B = P_ref.E @ L
        P = replace(P_ref, L=L, B=B, evaluable=B > 0)
        r = solve(P, "balanced", budget, lam)
        if r["feasible"]:
            Ys.append(r["y"])
    Y = np.array(Ys)
    sel = (Y > delta_t).mean(0)
    ranks = np.argsort(np.argsort(-Y, axis=1), axis=1)
    return dict(selection_frequency=sel, mean_allocation=Y.mean(0), min_allocation=Y.min(0),
                max_allocation=Y.max(0), rank_min=ranks.min(0), rank_max=ranks.max(0), n=len(Ys),
                delta_tonnes=delta_t,
                note="Frequency across the tested scenarios only; not a probability of real-world success.")
