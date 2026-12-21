"""Module 6 - reverse source attribution from source-tagged FORWARD simulations.

No currents are reversed. Attribution queries the recorded source-to-receptor connections:
  geographic   P(q | c, t) = E_q T[q,c,t] / sum_k E_k T[k,c,t]
  ecological   A[q, r]     = E_q L[q,r] / sum_k E_k L[k,r]
  window       A_W[q, r]   = E_q L_W[q,r] / sum_k E_k L_W[k,r],  L_W from encounter days in W only
  country      G[k, r]     = sum_{q in country k} E_q L[q,r]
Shares are of MODELLED river-origin exposure from the represented sources only. Unmodelled
sources (fishing gear, shipping, unrepresented rivers, legacy stocks) are unknown, not zero.
River-mouth country is hydrological connectivity, not responsibility for waste generation.
"""
from __future__ import annotations

import numpy as np

from .exposure import calendar_wrap


def ecological_shares(E, L):
    """Return (R_abs (Q,R), shares (Q,R) with NaN columns where total is not positive)."""
    Rabs = E[:, None] * np.nan_to_num(L)
    tot = Rabs.sum(0)
    with np.errstate(invalid="ignore", divide="ignore"):
        A = np.where(tot > 0, Rabs / tot, np.nan)
    return Rabs, A


def window_L(em, day_from, day_to):
    """L restricted to encounter calendar days [day_from, day_to] (cyclic, inclusive)."""
    Xc = calendar_wrap(em.X, em.year_days)
    if day_to >= day_from:
        days = np.arange(day_from, day_to + 1)
    else:
        days = np.concatenate([np.arange(day_from, em.year_days), np.arange(0, day_to + 1)])
    return Xc[:, :, days].sum(2)


def by_group(values_q, keys_q, n_groups):
    return np.bincount(keys_q, weights=values_q, minlength=n_groups)


def country_matrix(E, L, cohorts, sources):
    countries = sorted({s.country or "unknown" for s in sources})
    ci = {c: i for i, c in enumerate(countries)}
    key = np.array([ci[sources[i].country or "unknown"] for i in cohorts.source_index])
    Rabs = E[:, None] * np.nan_to_num(L)
    G = np.zeros((len(countries), L.shape[1]))
    np.add.at(G, key, Rabs)
    tot = G.sum(0)
    with np.errstate(invalid="ignore", divide="ignore"):
        Gn = np.where(tot > 0, G / tot, np.nan)
    return countries, G, Gn


def geographic_attribution(tr, E, grid, cohorts, n_sources, year_days):
    """Per calendar month, per cell: modelled floating mass by source (sparse triplets).

    Returns arrays (month, cell, source, tonnes_mean_over_month) for nonzero entries.
    """
    from .exposure import month_index_of_days
    mon = month_index_of_days(tr.n_days)
    t = tr.T_t.astype(np.int64)
    m = mon[t % year_days]           # recurring calendar month of the encounter day
    src = cohorts.source_index[tr.T_q]
    mass = E[tr.T_q] * tr.T_f
    days_in_m = np.bincount(mon[:year_days], minlength=12).astype(float)
    key = (m.astype(np.int64) * grid.n_cells + tr.T_c) * n_sources + src
    uk, inv = np.unique(key, return_inverse=True)
    val = np.bincount(inv, weights=mass) / days_in_m[uk // (grid.n_cells * n_sources)]
    s = uk % n_sources
    rest = uk // n_sources
    return (rest // grid.n_cells).astype(np.int8), (rest % grid.n_cells).astype(np.int32), s.astype(np.int16), val.astype(np.float32)


def counterfactual(E, L, x):
    """Prevent fraction x[q] of each cohort; returns baseline, revised and reduction per receptor."""
    x = np.clip(np.asarray(x, float), 0, 1)
    Ln = np.nan_to_num(L)
    base = E @ Ln
    rev = (E * (1 - x)) @ Ln
    return base, rev, base - rev
