"""Module 7 - constrained multi-objective prevention planning (linear programming, HiGHS).

Decision: y[q,k] >= 0 tonnes of baseline leakage prevented from cohort q in cost tier k.
  sum_k y[q,k] <= U_q = alpha E_q                     (cannot prevent more than is preventable)
  y[q,k] <= share_k E_q                               (tier width; convex costs -> cheap tiers first)
  sum_{q,k} cost_k y[q,k] <= C                        (resource budget, hypothetical units)
  optional: sum_m y[i,m] <= cap_i (annual per source); sum_i y[i,m] <= cap_m (monthly system);
            per-country budgets; minimum group benefit.
Benefit of receptor r: P_r(y) = sum_q y_q L[q,r] / B_r with B_r = sum_q E_q L[q,r] FIXED at the
baseline. Group objectives J_W, J_R are equal-weight means of P_r over receptors with known,
positive baseline within each group (so the number of reef regions cannot swamp the wildlife
group). Modes: mass, wildlife, reef, balanced (lambda J_W + (1-lambda) J_R), maxmin, custom.
All costs, capacities and preventable fractions are HYPOTHETICAL planning assumptions.
The optimiser only prevents leakage at fixed river sources; it never relocates plastic.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.optimize import linprog
from scipy.sparse import csr_matrix, hstack as shstack, vstack as svstack

from .config import OptimizationConfig


@dataclass
class Problem:
    E: np.ndarray          # (Q,)
    L: np.ndarray          # (Q,R) NaN-free EEI for evaluated receptors
    groups: np.ndarray     # (R,) 'wildlife'|'reef'
    receptor_ids: list
    source_index: np.ndarray
    month: np.ndarray
    country_index: np.ndarray
    tiers: list
    alpha: float
    B: np.ndarray          # (R,) fixed baseline exposure
    evaluable: np.ndarray  # (R,) bool: known & positive baseline


def make_problem(E, L, receptors, cohorts, sources, ocfg: OptimizationConfig, use=None):
    """`use`: boolean mask of receptors to include (default: wildlife + reef footprint)."""
    groups = np.array([r.group for r in receptors])
    kinds = np.array([r.kind for r in receptors])
    if use is None:
        use = (kinds == "habitat_use") | (kinds == "footprint")
    Lu = np.nan_to_num(L[:, use])
    B = E @ Lu
    countries = sorted({s.country or "unknown" for s in sources})
    cix = {c: i for i, c in enumerate(countries)}
    country_index = np.array([cix[sources[i].country or "unknown"] for i in cohorts.source_index])
    return Problem(E, Lu, groups[use], [r.receptor_id for r, u in zip(receptors, use) if u],
                   cohorts.source_index, cohorts.month, country_index, list(ocfg.tiers),
                   ocfg.preventable_fraction, B, B > 0)


def group_weights(P: Problem, lam=0.5, custom=None):
    """Receptor weights w_r (sum to 1), 50/50 between groups by default, equal within group."""
    w = np.zeros(len(P.B))
    if custom is not None:
        w = np.where(P.evaluable, np.asarray(custom, float), 0.0)
        s = w.sum()
        return w / s if s > 0 else w
    for g, share in (("wildlife", lam), ("reef", 1 - lam)):
        m = (P.groups == g) & P.evaluable
        if m.any() and share > 0:
            w[m] = share / m.sum()
    s = w.sum()
    return w / s if s > 0 else w


def leverage(P: Problem, w):
    """S_q = sum_r w_r L[q,r] / B_r (marginal weighted share of baseline exposure per tonne)."""
    with np.errstate(divide="ignore", invalid="ignore"):
        G = np.where(P.evaluable[None, :], P.L / np.where(P.B > 0, P.B, 1.0)[None, :], 0.0)
    return G @ w, G


def _base_constraints(P: Problem, budget, annual_cap=None, monthly_cap=None, country_budget=None):
    Q = len(P.E)
    K = len(P.tiers)
    n = Q * K
    cost = np.array([c for _, c in P.tiers])
    width = np.array([s for s, _ in P.tiers])
    bounds = [(0.0, float(width[k] * P.E[q])) for q in range(Q) for k in range(K)]
    rows, rhs, names = [], [], []
    rows.append(csr_matrix(np.tile(cost, Q)[None, :]))
    rhs.append(float(budget))
    names.append("budget")
    # preventable cap per cohort: sum_k y <= alpha E
    data = np.ones(n)
    ri = np.repeat(np.arange(Q), K)
    rows.append(csr_matrix((data, (ri, np.arange(n))), shape=(Q, n)))
    rhs += list(P.alpha * P.E)
    names += [f"preventable_{q}" for q in range(Q)]
    if annual_cap is not None:
        S = int(P.source_index.max()) + 1
        rows.append(csr_matrix((data, (np.repeat(P.source_index, K), np.arange(n))), shape=(S, n)))
        rhs += list(annual_cap)
        names += [f"annual_cap_source_{i}" for i in range(S)]
    if monthly_cap is not None:
        rows.append(csr_matrix((data, (np.repeat(P.month - 1, K), np.arange(n))), shape=(12, n)))
        rhs += list(monthly_cap)
        names += [f"monthly_cap_{m + 1}" for m in range(12)]
    if country_budget is not None:
        G = int(P.country_index.max()) + 1
        rows.append(csr_matrix((np.tile(cost, Q), (np.repeat(P.country_index, K), np.arange(n))), shape=(G, n)))
        rhs += list(country_budget)
        names += [f"country_budget_{g}" for g in range(G)]
    return n, bounds, rows, rhs, names, cost


def solve(P: Problem, mode="balanced", budget=1000.0, lam=0.5, custom=None, annual_cap=None,
          monthly_cap=None, country_budget=None, min_group=None, scenarios=None):
    """Solve one LP. Returns dict with status, allocation and evaluation.

    scenarios: optional list of (L_omega, B_omega) for robust 'worst' / 'expected' modes.
    """
    Q = len(P.E)
    K = len(P.tiers)
    n, bounds, rows, rhs, names, cost = _base_constraints(P, budget, annual_cap, monthly_cap, country_budget)
    extra_var = mode in ("maxmin", "worst")
    _, G = leverage(P, np.ones(len(P.B)))
    wW = group_weights(P, lam=1.0)
    wR = group_weights(P, lam=0.0)
    SW = G @ wW  # per-tonne J_W coefficient
    SR = G @ wR
    if mode == "mass":
        c_q = np.ones(Q)
    elif mode == "wildlife":
        c_q = SW
    elif mode == "reef":
        c_q = SR
    elif mode == "balanced":
        c_q = lam * SW + (1 - lam) * SR
    elif mode == "custom":
        c_q = G @ group_weights(P, custom=custom)
    elif mode == "expected":
        c_q = np.zeros(Q)
        for Lw, Bw in scenarios:
            Gw = np.where(Bw[None, :] > 0, Lw / np.where(Bw > 0, Bw, 1)[None, :], 0.0)
            c_q += (lam * Gw @ wW + (1 - lam) * Gw @ wR) / len(scenarios)
    else:
        c_q = None
    A_ub = svstack(rows).tocsr()
    b_ub = np.array(rhs, float)
    if min_group:
        for g, target in min_group.items():
            coef = np.repeat(SW if g == "wildlife" else SR, K)
            A_ub = svstack([A_ub, csr_matrix(-coef[None, :])]).tocsr()
            b_ub = np.append(b_ub, -float(target))
            names.append(f"min_{g}_benefit")
    if not extra_var:
        c = -np.repeat(c_q, K)
        res = linprog(c, A_ub=A_ub, b_ub=b_ub, bounds=bounds, method="highs")
    else:
        # variables [y..., z]; maximise z s.t. z <= J_i(y) for each objective i
        objs = [SW, SR] if mode == "maxmin" else [
            lam * (np.where(Bw[None, :] > 0, Lw / np.where(Bw > 0, Bw, 1)[None, :], 0.0) @ wW) +
            (1 - lam) * (np.where(Bw[None, :] > 0, Lw / np.where(Bw > 0, Bw, 1)[None, :], 0.0) @ wR)
            for Lw, Bw in scenarios]
        A_ub = shstack([A_ub, csr_matrix((A_ub.shape[0], 1))], format="csr")
        extra = [np.append(-np.repeat(o, K), 1.0) for o in objs]
        A_ub = svstack([A_ub, csr_matrix(np.array(extra))]).tocsr()
        b_ub = np.append(b_ub, np.zeros(len(objs)))
        c = np.zeros(n + 1)
        c[-1] = -1.0
        res = linprog(c, A_ub=A_ub, b_ub=b_ub, bounds=bounds + [(0, None)], method="highs")
    out = dict(mode=mode, budget=budget, lam=lam, solver="scipy.optimize.linprog(method='highs')",
               solver_status=int(res.status), solver_message=res.message,
               feasible=bool(res.status == 0))
    if res.status != 0:
        out["feasibility_status"] = "infeasible" if res.status == 2 else "failed"
        return out
    yk = res.x[:n].reshape(Q, K)
    y = yk.sum(1)
    out.update(evaluate(P, y, lam=lam))
    out["feasibility_status"] = "optimal"
    out["objective_value"] = float(-res.fun)
    out["y_tiers"] = yk
    slack = b_ub - A_ub @ res.x
    binding = [nm for nm, s in zip(names, slack[:len(names)]) if s < 1e-6 * max(1.0, budget)]
    out["binding_constraints"] = [b for b in binding if not b.startswith("preventable_")][:20]
    out["n_cohorts_at_preventable_cap"] = int(sum(1 for b in binding if b.startswith("preventable_")))
    out["resource_used"] = float((yk * cost[None, :]).sum())
    out["unused_resources"] = float(budget - out["resource_used"])
    return out


def evaluate(P: Problem, y, lam=0.5, L=None, B=None):
    """Evaluate a fixed allocation y (Q,) against (possibly different) L and fixed baseline B."""
    L = P.L if L is None else L
    B = P.B if B is None else B
    ev = B > 0
    avoided = y @ L
    with np.errstate(invalid="ignore", divide="ignore"):
        Pr = np.where(ev, avoided / np.where(ev, B, 1.0), np.nan)
    wm = (P.groups == "wildlife") & ev
    rm = (P.groups == "reef") & ev
    JW = float(np.nanmean(Pr[wm])) if wm.any() else float("nan")
    JR = float(np.nanmean(Pr[rm])) if rm.any() else float("nan")
    return dict(y=y, prevented_tonnes=float(y.sum()), residual_tonnes=float((P.E - y).sum()),
                receptor_reduction=Pr, J_wildlife=JW, J_reef=JR,
                J_balanced=float(lam * JW + (1 - lam) * JR) if wm.any() and rm.any() else float("nan"),
                excluded_receptors=[rid for rid, e in zip(P.receptor_ids, ev) if not e])


def mass_first_range(P: Problem, budget, lam=0.5, **kw):
    """Exact mass-first benchmark: maximise prevented mass; because the mass optimum is usually
    not unique, also report the best and worst ecological outcome among mass-optimal plans."""
    m = solve(P, "mass", budget, lam, **kw)
    if not m["feasible"]:
        return m, None, None
    target = m["prevented_tonnes"] * (1 - 1e-9)
    # max/min balanced benefit subject to mass >= target: use min_group style extra constraint
    Q, K = len(P.E), len(P.tiers)
    n, bounds, rows, rhs, names, cost = _base_constraints(P, budget, kw.get("annual_cap"), kw.get("monthly_cap"),
                                                          kw.get("country_budget"))
    A = svstack(rows + [csr_matrix(-np.ones((1, n)))]).tocsr()
    b = np.append(np.array(rhs, float), -target)
    _, G = leverage(P, np.ones(len(P.B)))
    cq = lam * (G @ group_weights(P, 1.0)) + (1 - lam) * (G @ group_weights(P, 0.0))
    outs = []
    for sign in (-1, 1):  # -1: maximise ecology (best case), +1: minimise (worst case)
        r = linprog(sign * np.repeat(cq, K), A_ub=A, b_ub=b, bounds=bounds, method="highs")
        outs.append(evaluate(P, r.x.reshape(Q, K).sum(1), lam) if r.status == 0 else None)
    return m, outs[0], outs[1]


def largest_emitters_first(P: Problem, budget):
    """Conventional heuristic (labelled heuristic): fund cohorts in order of baseline mass,
    cheapest tier first, until the budget is spent."""
    Q, K = len(P.E), len(P.tiers)
    y = np.zeros(Q)
    left = budget
    for k, (share, cost) in enumerate(P.tiers):
        for q in np.argsort(-P.E):
            cap = min(share * P.E[q], P.alpha * P.E[q] - y[q])
            take = min(cap, left / cost)
            if take <= 0:
                continue
            y[q] += take
            left -= take * cost
            if left <= 1e-12:
                return y
    return y


def proportional(P: Problem, budget):
    """Uniform proportional prevention: the same share s of every cohort, cheapest tier first."""
    Q = len(P.E)
    y = np.zeros(Q)
    left = budget
    tot = P.E.sum()
    for share, cost in P.tiers:
        need = share * tot * cost
        f = min(1.0, left / need) if need > 0 else 0
        y += f * share * P.E
        left -= f * need
        if left <= 1e-12:
            break
    return y


def pareto(P: Problem, budget, n_lambda=11, n_eps=8, **kw):
    pts = []
    for lam in np.linspace(0, 1, n_lambda):
        r = solve(P, "balanced", budget, lam, **kw)
        if r["feasible"]:
            pts.append(dict(method="weighted", lam=float(lam), J_wildlife=r["J_wildlife"], J_reef=r["J_reef"],
                            prevented_tonnes=r["prevented_tonnes"], y=r["y"]))
    w_max = solve(P, "wildlife", budget, **kw)
    if w_max["feasible"]:
        for eps in np.linspace(0, w_max["J_wildlife"], n_eps):
            r = solve(P, "reef", budget, min_group={"wildlife": eps}, **kw)
            if r["feasible"]:
                pts.append(dict(method="epsilon", eps=float(eps), J_wildlife=r["J_wildlife"], J_reef=r["J_reef"],
                                prevented_tonnes=r["prevented_tonnes"], y=r["y"]))
    # remove duplicates and dominated points
    keep = []
    tol = 1e-9
    for i, a in enumerate(pts):
        dom = any((b["J_wildlife"] >= a["J_wildlife"] - tol and b["J_reef"] >= a["J_reef"] - tol and
                   (b["J_wildlife"] > a["J_wildlife"] + tol or b["J_reef"] > a["J_reef"] + tol)) for b in pts)
        dup = any(abs(b["J_wildlife"] - a["J_wildlife"]) < 1e-7 and abs(b["J_reef"] - a["J_reef"]) < 1e-7 for b in keep)
        if not dom and not dup:
            keep.append(a)
    keep.sort(key=lambda p: p["J_wildlife"])
    return keep
