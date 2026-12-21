"""Module 2 - mass-conserving, source-preserving stochastic Lagrangian transport.

dX = U(X, t) dt + sqrt(2K) dW, integrated with an RK2 (midpoint) advective step and an
Euler-Maruyama diffusive increment, in local metric coordinates converted to lon/lat:
    dphi = dy / R,   dlambda = dx / (R cos phi)
Particles carry (particle_id, source_id, release_month, release_time, lon, lat, mass, status,
scenario_id). Status is mutually exclusive: 0 unreleased, 1 floating, 2 beached,
3 outside domain, 4 removed (reserved for at-sea removal; no such intervention is modelled).
Beaching is an absorbing boundary: a step whose midpoint or end lands on the land raster leaves
the particle at its last wet position with status 2. No sinking, fragmentation or degradation.

Outputs per scenario (all sparse):
    T rows: (cohort, day, cell, fraction of cohort mass floating in that cell at that day)
    fate:   (cohort, day, [unreleased, floating, beached, outside, removed]) fractions
    tracks: daily positions of a subsample of particles for display
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .config import DOMAIN, EARTH_RADIUS_M, REFERENCE_YEAR, TransportConfig
from .currents import CurrentField
from .emissions import days_in_months
from .grid import LandMask, OceanGrid

UNRELEASED, FLOATING, BEACHED, OUTSIDE, REMOVED = 0, 1, 2, 3, 4
STATUS_NAMES = ["unreleased", "floating", "beached", "outside_domain", "removed"]


@dataclass
class Cohorts:
    source_index: np.ndarray   # (Q,)
    month: np.ndarray          # (Q,) 1..12
    mass: np.ndarray           # (Q,) tonnes E_q
    release_lon: np.ndarray    # (Q,)
    release_lat: np.ndarray
    month_start_day: np.ndarray  # (Q,) days since Jan 1
    month_days: np.ndarray


def make_cohorts(sources, year=REFERENCE_YEAR) -> Cohorts:
    dm = days_in_months(year)
    starts = np.concatenate([[0], np.cumsum(dm)[:-1]])
    si, mm, ms, rl, rt, sd, nd = [], [], [], [], [], [], []
    for i, s in enumerate(sources):
        for m in range(12):
            si.append(i); mm.append(m + 1); ms.append(s.monthly_emission_tonnes[m])
            rl.append(s.release_lon); rt.append(s.release_lat); sd.append(starts[m]); nd.append(dm[m])
    return Cohorts(np.array(si), np.array(mm), np.array(ms, float), np.array(rl), np.array(rt),
                   np.array(sd, float), np.array(nd, float))


@dataclass
class TransportResult:
    cfg: TransportConfig
    n_per_cohort: int
    n_days: int
    T_q: np.ndarray        # (nnz,) int32 cohort
    T_t: np.ndarray        # (nnz,) int16 day index
    T_c: np.ndarray        # (nnz,) int32 cell id
    T_f: np.ndarray        # (nnz,) float32 fraction
    T_age: np.ndarray      # (nnz,) float32 mean particle age (days) of that entry
    fate: np.ndarray       # (Q, n_days, 5) fractions
    tracks: np.ndarray     # (n_tracks, horizon+1, 2) float32 lon/lat (NaN when not floating)
    track_meta: np.ndarray  # (n_tracks, 3) cohort, particle k, release day
    track_status: np.ndarray  # (n_tracks,) final status
    first_entry: dict      # filled by receptors (Module 4) from per-particle cell histories
    p_cells: np.ndarray    # (P, horizon+1) int32 cell id per particle per age-day (-1 not floating)
    p_cohort: np.ndarray   # (P,)
    p_release: np.ndarray  # (P,) release day (float)
    filled_time_share: float
    missing_velocity_steps: int
    stats: dict


def _deg_step(lat, dx_m, dy_m):
    dlat = np.degrees(dy_m / EARTH_RADIUS_M)
    coslat = np.maximum(np.cos(np.radians(lat)), 1e-6)  # pole guard (domain is far from poles)
    dlon = np.degrees(dx_m / (EARTH_RADIUS_M * coslat))
    return dlon, dlat


def wrap_lon(lon):
    return (lon + 180.0) % 360.0 - 180.0


def step_particles(lon, lat, t_days, field: CurrentField, land: LandMask | None, dt_s, K, rng,
                   domain=DOMAIN):
    """One RK2 + Euler-Maruyama step for arrays of floating particles.

    Returns new lon, lat, status code per particle (FLOATING/BEACHED/OUTSIDE), missing-velocity
    mask and filled-velocity mask.
    """
    dt_d = dt_s / 86400.0
    u1, v1, m1 = field.sample(lon, lat, t_days)
    dlon, dlat = _deg_step(lat, u1 * dt_s / 2, v1 * dt_s / 2)
    lon_m, lat_m = wrap_lon(lon + dlon), lat + dlat
    u2, v2, m2 = field.sample(lon_m, lat_m, t_days + dt_d / 2)
    if K > 0:
        sig = np.sqrt(2.0 * K * dt_s)
        ex = rng.standard_normal(lon.shape) * sig
        ey = rng.standard_normal(lon.shape) * sig
    else:
        ex = ey = 0.0
    dx = u2 * dt_s + ex
    dy = v2 * dt_s + ey
    dlon, dlat = _deg_step(lat, dx, dy)
    new_lon = wrap_lon(lon + dlon)
    new_lat = lat + dlat
    status = np.full(lon.shape, FLOATING, dtype=np.int8)
    if land is not None:
        mlon, mlat = _deg_step(lat, dx / 2, dy / 2)
        hit = land.is_land(wrap_lon(lon + mlon), lat + mlat) | land.is_land(new_lon, new_lat)
        status[hit] = BEACHED
        new_lon = np.where(hit, lon, new_lon)
        new_lat = np.where(hit, lat, new_lat)
    out = ((new_lon < domain["lon_min"]) | (new_lon > domain["lon_max"]) |
           (new_lat < domain["lat_min"]) | (new_lat > domain["lat_max"])) & (status == FLOATING)
    status[out] = OUTSIDE
    filled = field.filled_at(lon, lat)
    return new_lon, new_lat, status, (m1 | m2), filled


def run_transport(cohorts: Cohorts, field: CurrentField, land: LandMask, grid: OceanGrid,
                  cfg: TransportConfig, n_track_per_cohort: int = 6) -> TransportResult:
    rng = np.random.default_rng(cfg.seed)
    Q = len(cohorts.mass)
    N = cfg.particles_per_cohort
    P = Q * N
    H = cfg.horizon_days
    p_cohort = np.repeat(np.arange(Q), N)
    kk = np.tile(np.arange(N), Q)
    # stagger releases uniformly through each calendar month
    p_release = cohorts.month_start_day[p_cohort] + (kk + 0.5) / N * cohorts.month_days[p_cohort]
    lon = cohorts.release_lon[p_cohort].astype(float).copy()
    lat = cohorts.release_lat[p_cohort].astype(float).copy()
    status = np.zeros(P, dtype=np.int8)
    year_days = int(days_in_months(REFERENCE_YEAR).sum())
    n_days = year_days + H + 1
    dt_s = cfg.dt_hours * 3600.0
    steps_per_day = int(round(24.0 / cfg.dt_hours))
    p_cells = np.full((P, H + 1), -1, dtype=np.int32)
    # display tracks: first n_track particles of each cohort
    track_sel = np.nonzero(kk < n_track_per_cohort)[0]
    track_pos = np.full((len(track_sel), H + 1, 2), np.nan, dtype=np.float32)
    track_index = -np.ones(P, dtype=np.int64)
    track_index[track_sel] = np.arange(len(track_sel))
    fate = np.zeros((Q, n_days, 5))
    filled_time = 0.0
    float_time = 0.0
    missing_steps = 0
    t = 0.0
    for day in range(n_days):
        # --- daily snapshot at t = day (00:00) ---
        age = day - p_release
        released = age >= 0
        status[released & (status == UNRELEASED)] = FLOATING
        live_window = released & (age <= H)
        fl = live_window & (status == FLOATING)
        idx = np.nonzero(fl)[0]
        if len(idx):
            a = np.floor(age[idx]).astype(np.int64)
            c = grid.cell_index(lon[idx], lat[idx])
            p_cells[idx, a] = c
            ti = track_index[idx]
            m = ti >= 0
            track_pos[ti[m], a[m], 0] = lon[idx[m]]
            track_pos[ti[m], a[m], 1] = lat[idx[m]]
        # fate accounting per cohort (fractions of cohort particle count; equal masses within a cohort)
        within = released & (age <= H)
        for s_code in (FLOATING, BEACHED, OUTSIDE, REMOVED):
            sel = within & (status == s_code)
            fate[:, day, s_code] = np.bincount(p_cohort[sel], minlength=Q) / N
        # particles past the horizon keep their last status in the accounting (tracking ended)
        ended = released & (age > H)
        for s_code in (FLOATING, BEACHED, OUTSIDE, REMOVED):
            sel = ended & (status == s_code)
            fate[:, day, s_code] += np.bincount(p_cohort[sel], minlength=Q) / N
        fate[:, day, UNRELEASED] = np.bincount(p_cohort[~released], minlength=Q) / N
        if day == n_days - 1:
            break
        # --- integrate one day ---
        for _ in range(steps_per_day):
            act = (status == FLOATING) & (t - p_release <= H)
            # particles released during this step start moving from the next step
            act &= (t >= p_release)
            ia = np.nonzero(act)[0]
            if len(ia) == 0:
                t += dt_s / 86400.0
                status[(status == UNRELEASED) & (t >= p_release)] = FLOATING
                continue
            nl, nt, st, miss, fil = step_particles(lon[ia], lat[ia], t, field, land, dt_s,
                                                   cfg.diffusivity_m2s, rng)
            lon[ia], lat[ia] = nl, nt
            status[ia] = st
            missing_steps += int(miss.sum())
            filled_time += float(fil.sum())
            float_time += len(ia)
            t += dt_s / 86400.0
            status[(status == UNRELEASED) & (t >= p_release)] = FLOATING
    # sparse transport tensor T[q, t, c]: aggregate per (cohort, absolute day, cell)
    pi, ai = np.nonzero(p_cells >= 0)
    cells = p_cells[pi, ai]
    # snapshot at integer day D with age a = floor(D - release): D = ceil(release) + a
    absday = np.ceil(p_release[pi]).astype(np.int64) + ai
    q = p_cohort[pi]
    key = (q.astype(np.int64) * n_days + absday) * grid.n_cells + cells
    uk, inv = np.unique(key, return_inverse=True)
    frac = np.bincount(inv, minlength=len(uk)) / N
    agesum = np.bincount(inv, weights=(absday - p_release[pi]), minlength=len(uk))
    cnt = np.bincount(inv, minlength=len(uk))
    T_c = (uk % grid.n_cells).astype(np.int32)
    rest = uk // grid.n_cells
    T_t = (rest % n_days).astype(np.int16)
    T_q = (rest // n_days).astype(np.int32)
    stats = dict(particles=int(P), cohorts=int(Q), particles_per_cohort=N, n_days=int(n_days),
                 dt_hours=cfg.dt_hours, steps=int((n_days - 1) * steps_per_day),
                 final_fate={STATUS_NAMES[k]: float(fate[:, -1, k].mean()) for k in range(5)})
    return TransportResult(cfg, N, n_days, T_q, T_t, T_c, frac.astype(np.float32),
                           (agesum / cnt).astype(np.float32), fate, track_pos,
                           np.stack([p_cohort[track_sel], kk[track_sel], p_release[track_sel]], 1),
                           status[track_sel].copy(), {}, p_cells, p_cohort, p_release,
                           filled_time / max(float_time, 1.0), missing_steps, stats)


def mass_report(tr: TransportResult, cohorts: Cohorts, tol=1e-9):
    """Module 2/8 mass accounting: released = floating + beached + outside + removed, every day."""
    E = cohorts.mass
    rel_frac = 1.0 - tr.fate[:, :, UNRELEASED]
    acc = tr.fate[:, :, FLOATING] + tr.fate[:, :, BEACHED] + tr.fate[:, :, OUTSIDE] + tr.fate[:, :, REMOVED]
    err = np.abs(rel_frac - acc)
    # tensor totals agree with floating mass inside the tracked horizon
    Q, D = tr.fate.shape[:2]
    tens = np.zeros((Q, D))
    np.add.at(tens, (tr.T_q, tr.T_t.astype(np.int64)), tr.T_f)
    released_m = (E[:, None] * rel_frac)
    return dict(max_fraction_error=float(err.max()),
                max_relative_mass_error=float((np.abs(E[:, None] * (rel_frac - acc))).max() / max(E.max(), 1e-12)),
                passes=bool(err.max() < 1e-9 + tol),
                tensor_vs_floating_max_diff=float(np.abs(tens - _floating_in_window(tr)).max()),
                total_released_tonnes=float(released_m[:, -1].sum()),
                final=dict(floating=float((E * tr.fate[:, -1, FLOATING]).sum()),
                           beached=float((E * tr.fate[:, -1, BEACHED]).sum()),
                           outside=float((E * tr.fate[:, -1, OUTSIDE]).sum()),
                           removed=float((E * tr.fate[:, -1, REMOVED]).sum())))


def _floating_in_window(tr: TransportResult):
    """Floating fraction restricted to particles inside the tracked horizon (what T counts)."""
    Q = tr.fate.shape[0]
    D = tr.n_days
    out = np.zeros((Q, D))
    pi, ai = np.nonzero(tr.p_cells >= 0)
    absday = np.ceil(tr.p_release[pi]).astype(np.int64) + ai
    np.add.at(out, (tr.p_cohort[pi], absday), 1.0 / tr.n_per_cohort)
    return out
