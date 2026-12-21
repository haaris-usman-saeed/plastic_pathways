"""Module 5 - Ecological Exposure Intensity (EEI) and Critical Collision Windows (CCW).

For cohort q = (source, emission month), receptor r, day t (dt = 1 day):
  wildlife   X[q,s,t] = sum_c T[q,c,t] H[s,month(t),c] / A_c          (per tonne emitted)
  reef       X[q,j,t] = sum_c T[q,c,t] F[j,c] / A_j                    (area-normalised, per tonne)
  L[q,r] = sum_t X[q,r,t] dt      (EEI; days km^-2 per tonne)      R[q,r] = E_q L[q,r]
H is probability mass per cell (not density) and is not multiplied by area again.
Unknown habitat months give NaN X (unknown, not zero); L sums known days only and the share of
floating cohort time that fell in known days is reported as coverage.

Approximation (documented): A_c is the modelled ocean area of the cell, floored at 5% of the
cell's full area so that coastal cells whose wet fraction the 1/20 deg raster under-resolves
do not produce singular concentrations.

CCW: on the recurring-year calendar (encounter day modulo the year, i.e. assuming the same
emission pattern repeats annually), Z[r,d] = sum_q E_q X[q,r,d]; windows are runs of days with
Z >= Q_p(Z) (default p = 90) and Z > 0 on covered days. The percentile is a relative
prioritisation criterion, not a toxicity threshold.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np

from .config import REFERENCE_YEAR
from .grid import OceanGrid

AREA_FLOOR_SHARE = 0.05


@dataclass
class Receptor:
    receptor_id: str
    name: str
    group: str            # 'wildlife' | 'reef'
    kind: str             # 'habitat_use' | 'footprint' | 'proximity'
    units_L: str
    units_R: str
    area_km2: float | None
    meta: dict


def month_index_of_days(n_days, shift_days=0, year=REFERENCE_YEAR):
    d0 = date(year, 1, 1)
    return np.array([(d0 + timedelta(days=int(t - shift_days))).month - 1 for t in range(n_days)])


def effective_area(grid: OceanGrid):
    a = grid.ocean_area_km2.ravel()
    return np.maximum(a, AREA_FLOOR_SHARE * grid.area_km2.ravel())


@dataclass
class ExposureModel:
    receptors: list
    X: np.ndarray          # (Q, R, D) per tonne; NaN = unknown
    floatfrac: np.ndarray  # (Q, D) floating fraction in tracked window
    L: np.ndarray          # (Q, R)
    coverage: np.ndarray   # (Q, R) share of floating cohort-time on known days
    lag_hist: np.ndarray   # (R, nbins) per-tonne-emitted weighted, by age bin (unweighted by E)
    lag_hist_q: np.ndarray  # (Q, R, nbins)
    lag_bins: np.ndarray
    mass_overlap: np.ndarray  # (Q, R, D) reef footprint/proximity: fraction of cohort overlapping (tonnes/tonne)
    arrival_frac: np.ndarray  # (Q, R) distinct particle-arrival fraction (reef receptors), NaN for wildlife
    first_arrival_day: np.ndarray  # (Q, R) median age at first arrival, NaN if none
    n_days: int
    year_days: int


def compute_exposure(tr, grid: OceanGrid, populations, reefs, shift_days=0, H_override=None,
                     lag_bin_days=5) -> ExposureModel:
    Q = tr.fate.shape[0]
    D = tr.n_days
    Aeff = effective_area(grid)
    mon = month_index_of_days(D, shift_days)
    receptors = []
    for p in populations:
        if not p.eligible:
            continue
        receptors.append(Receptor(p.receptor_id, f"{p.species} - {p.population_id}", "wildlife", "habitat_use",
                                  "days km^-2 per tonne emitted (habitat-use weighted)",
                                  "tonne-days km^-2 (habitat-use weighted)", None,
                                  dict(n_individuals=p.n_individuals, months=p.n_individuals_month.tolist(),
                                       flags=p.flags, source=p.source_dataset)))
    for r in reefs:
        receptors.append(Receptor(r.receptor_id, r.receptor_name, "reef", r.kind,
                                  "days km^-2 per tonne emitted (area-normalised)",
                                  "tonne-days km^-2", r.area_km2,
                                  dict(region=r.region, n_polygons=r.n_polygons, flags=r.flags)))
    R = len(receptors)
    X = np.zeros((Q, R, D))
    MO = np.zeros((Q, R, D))
    nb = int(np.ceil((tr.cfg.horizon_days + 1) / lag_bin_days))
    lag_q = np.zeros((Q, R, nb))
    key = tr.T_q.astype(np.int64) * D + tr.T_t.astype(np.int64)
    f = tr.T_f.astype(float)
    c = tr.T_c.astype(np.int64)
    age_bin = np.minimum((tr.T_age // lag_bin_days).astype(np.int64), nb - 1)
    floatfrac = np.bincount(key, weights=f, minlength=Q * D).reshape(Q, D)
    known_day = np.ones((R, D), dtype=bool)
    eligible = [p for p in populations if p.eligible]
    for ri, rec in enumerate(receptors):
        if rec.group == "wildlife":
            pop = eligible[ri]
            H = H_override[pop.receptor_id] if H_override and pop.receptor_id in H_override else pop.H
            Hm = H[mon[tr.T_t.astype(np.int64)], c]          # NaN on unknown months
            vals = f * Hm / Aeff[c]
            unknown_month = np.isnan(H[:, 0])
            known_day[ri] = ~unknown_month[mon]
            vals = np.where(np.isnan(vals), 0.0, vals)
            X[:, ri, :] = np.bincount(key, weights=vals, minlength=Q * D).reshape(Q, D)
            X[:, ri, ~known_day[ri]] = np.nan
        else:
            reef = reefs[ri - len(eligible)]
            Fv = np.zeros(grid.n_cells)
            Fv[reef.cells] = reef.F_cells
            ov = f * Fv[c]
            MO[:, ri, :] = np.bincount(key, weights=ov, minlength=Q * D).reshape(Q, D)
            vals = ov / max(reef.area_km2, 1e-12)
            X[:, ri, :] = MO[:, ri, :] / max(reef.area_km2, 1e-12)
        # lag histogram by cohort
        kq = tr.T_q.astype(np.int64) * nb + age_bin
        lag_q[:, ri, :] = np.bincount(kq, weights=vals, minlength=Q * nb).reshape(Q, nb)
    L = np.nansum(X, axis=2)
    cov = np.zeros((Q, R))
    tot = floatfrac.sum(1)
    for ri in range(R):
        kn = (floatfrac * known_day[ri][None, :]).sum(1)
        cov[:, ri] = np.where(tot > 0, kn / np.maximum(tot, 1e-300), np.nan)
    # distinct arrivals (reef receptors): first entry of each particle into a receptor cell
    arr = np.full((Q, R), np.nan)
    first = np.full((Q, R), np.nan)
    N = tr.n_per_cohort
    pc = tr.p_cells
    for ri, rec in enumerate(receptors):
        if rec.group != "reef":
            continue
        reef = reefs[ri - len(eligible)]
        look = np.zeros(grid.n_cells + 1, dtype=bool)
        look[reef.cells] = True
        hit = look[np.where(pc >= 0, pc, grid.n_cells)]
        any_hit = hit.any(1)
        fa = np.where(any_hit, hit.argmax(1), -1)
        arr[:, ri] = np.bincount(tr.p_cohort[any_hit], minlength=Q) / N
        for q in np.unique(tr.p_cohort[any_hit]):
            sel = (tr.p_cohort == q) & any_hit
            first[q, ri] = float(np.median(fa[sel]))
    lag_hist = lag_q.sum(0)
    year_days = 366 if REFERENCE_YEAR % 4 == 0 else 365
    return ExposureModel(receptors, X, floatfrac, L, cov, lag_hist, lag_q,
                         np.arange(nb) * lag_bin_days, MO, arr, first, D, year_days)


def calendar_wrap(arr_qrd, year_days):
    """Fold actual days onto the recurring calendar year (sum of contributions)."""
    Q, R, D = arr_qrd.shape
    out = np.zeros((Q, R, year_days))
    for t in range(D):
        out[:, :, t % year_days] += np.nan_to_num(arr_qrd[:, :, t])
    return out


def known_calendar(em: ExposureModel):
    """(R, year_days) bool: habitat month known on that calendar day."""
    kn = ~np.isnan(em.X).any(axis=0)  # (R, D) - NaN rows are receptor-wide by construction
    out = np.zeros((len(em.receptors), em.year_days), dtype=bool)
    for t in range(em.n_days):
        out[:, t % em.year_days] |= kn[:, t]
    return out


def critical_windows(em: ExposureModel, E, percentile=90.0, sources=None, cohorts=None):
    """Return per-receptor CCW list computed from baseline emissions E (Q,)."""
    Xc = calendar_wrap(em.X, em.year_days)           # (Q,R,Y)
    kn = known_calendar(em)
    Z = np.einsum("q,qry->ry", E, Xc)
    out = {}
    d0 = date(REFERENCE_YEAR, 1, 1)
    for ri, rec in enumerate(em.receptors):
        z = Z[ri]
        cov = kn[ri]
        res = dict(threshold=None, windows=[], status="ok", percentile=percentile,
                   series=z.tolist(), known=cov.tolist())
        if not cov.any():
            res["status"] = "unknown_coverage"
            out[rec.receptor_id] = res
            continue
        if not (z[cov] > 0).any():
            res["status"] = "no_modelled_exposure"
            out[rec.receptor_id] = res
            continue
        th = float(np.percentile(z[cov], percentile))
        res["threshold"] = th
        qual = cov & (z >= th) & (z > 0)
        runs = _runs(qual)
        total = float(z[cov].sum())
        for a, b in runs:  # inclusive day indices, cyclic (b may be < a)
            days = np.arange(a, b + 1) if b >= a else np.concatenate([np.arange(a, em.year_days), np.arange(0, b + 1)])
            contrib = E * Xc[:, ri, days].sum(1)   # per cohort
            csum = contrib.sum()
            dom = []
            if cohorts is not None and sources is not None and csum > 0:
                by_src = np.bincount(cohorts.source_index, weights=contrib, minlength=len(sources))
                for si in np.argsort(-by_src)[:3]:
                    if by_src[si] <= 0:
                        continue
                    dom.append(dict(source_id=sources[si].source_id, share=float(by_src[si] / csum)))
                by_m = np.bincount(cohorts.month - 1, weights=contrib, minlength=12)
                dm = [dict(month=int(m + 1), share=float(by_m[m] / csum)) for m in np.argsort(-by_m)[:3] if by_m[m] > 0]
            else:
                dm = []
            res["windows"].append(dict(
                start=str(d0 + timedelta(days=int(a))), end=str(d0 + timedelta(days=int(b))),
                start_day=int(a), end_day=int(b), n_days=int(len(days)),
                peak=float(z[days].max()), cumulative=float(z[days].sum()),
                share_of_total=float(z[days].sum() / total) if total else None,
                dominant_sources=dom, dominant_emission_months=dm))
        out[rec.receptor_id] = res
    return out, Z


def _runs(mask):
    n = len(mask)
    if mask.all():
        return [(0, n - 1)]
    runs = []
    i = 0
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and mask[j + 1]:
                j += 1
            runs.append([i, j])
            i = j + 1
        else:
            i += 1
    if len(runs) > 1 and runs[0][0] == 0 and runs[-1][1] == n - 1:
        runs[0][0] = runs[-1][0]
        runs.pop()
    return [tuple(r) for r in runs]


def mean_lag(em: ExposureModel, E, ri):
    """Exposure-weighted mean, median, P10, P90 age (days) at encounter for receptor ri."""
    h = np.einsum("q,qb->b", E, em.lag_hist_q[:, ri, :])
    s = h.sum()
    if s <= 0:
        return None
    mids = em.lag_bins + (em.lag_bins[1] - em.lag_bins[0]) / 2
    cdf = np.cumsum(h) / s
    q = lambda p: float(mids[np.searchsorted(cdf, p)])
    return dict(mean=float((h * mids).sum() / s), median=q(0.5), p10=q(0.1), p90=q(0.9),
                hist=(h / s).tolist(), bin_days=float(em.lag_bins[1] - em.lag_bins[0]))
