"""Ocean surface current fields for Module 2.

Primary input: OSCAR (Ocean Surface Current Analysis Real-time) third-degree, 5-day
composites, total velocity u/v at 15 m (geostrophic + Ekman + buoyancy), served by
NOAA CoastWatch ERDDAP dataset `jplOscar`. OSCAR does NOT include Stokes drift or direct
windage; neither is added here (no wave or wind product was ingested), so nothing is
double-counted.

Handling of gaps (documented approximations, all flagged):
* Spatial: OSCAR masks cells near coasts and over shallow banks (e.g. the Florida Straits).
  Wet cells (per Natural Earth 10m) without an OSCAR value are filled by iterative
  neighbour averaging (Laplace in-painting) from valid OSCAR cells. `filled` marks them;
  the transport engine records how much particle-time is spent in filled velocity.
* Temporal: snapshots are irregular (gaps up to 35 days in 2012). Velocity is linearly
  interpolated in time between bracketing snapshots.
* Carryover: the ERDDAP mirror holds only 15 snapshots for 2013. Plastic carried past
  31 Dec 2012 is advected with the 2012 field at the same calendar date (recurring-year,
  cyclostationary approximation).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.io import netcdf_file

from .config import DOMAIN, RAW, REFERENCE_YEAR
from .geo import rasterize_rings
from .grid import _ne10m_rings_in_domain


@dataclass
class CurrentField:
    lon: np.ndarray        # (nx,) ascending, -180..180
    lat: np.ndarray        # (ny,) ascending
    t_days: np.ndarray     # (nt,) days since Jan 1 of the reference year, ascending
    period_days: float     # cyclic period (366 for 2012) or 0 for none
    u: np.ndarray          # (nt, ny, nx) m/s, NaN = no data (after policy)
    v: np.ndarray
    filled: np.ndarray     # (ny, nx) bool: velocity came from in-painting
    provenance: str
    label: str             # 'observed-analysis' | 'synthetic'

    def _tindex(self, t):
        t = np.asarray(t, dtype=float)
        if len(self.t_days) == 1:  # steady field
            z = np.zeros(t.shape, dtype=np.int64)
            return z, z, np.zeros(t.shape)
        if self.period_days:
            t = np.mod(t, self.period_days)
            tt = np.concatenate([self.t_days, [self.t_days[0] + self.period_days]])
        else:
            tt = self.t_days
            t = np.clip(t, tt[0], tt[-1])
        k = np.clip(np.searchsorted(tt, t, side="right") - 1, 0, len(tt) - 2)
        w = (t - tt[k]) / (tt[k + 1] - tt[k])
        k1 = (k + 1) % len(self.t_days)
        return k, k1, w

    def sample(self, lon, lat, t):
        """Bilinear in space, linear in time. Returns u, v (m/s) and a 'missing' mask."""
        lon = np.asarray(lon, dtype=float)
        lat = np.asarray(lat, dtype=float)
        dx = self.lon[1] - self.lon[0]
        dy = self.lat[1] - self.lat[0]
        fx = (lon - self.lon[0]) / dx
        fy = (lat - self.lat[0]) / dy
        i0 = np.clip(np.floor(fx).astype(np.int64), 0, len(self.lon) - 2)
        j0 = np.clip(np.floor(fy).astype(np.int64), 0, len(self.lat) - 2)
        ax = np.clip(fx - i0, 0, 1)
        ay = np.clip(fy - j0, 0, 1)
        k0, k1, wt = self._tindex(t)
        if np.ndim(wt) == 0:
            wt = np.full(lon.shape, float(wt))
            k0 = np.full(lon.shape, int(k0))
            k1 = np.full(lon.shape, int(k1))
        out = []
        for F in (self.u, self.v):
            acc = 0.0
            for kk, wk in ((k0, 1 - wt), (k1, wt)):
                c00 = F[kk, j0, i0]
                c10 = F[kk, j0, i0 + 1]
                c01 = F[kk, j0 + 1, i0]
                c11 = F[kk, j0 + 1, i0 + 1]
                acc = acc + wk * ((1 - ax) * (1 - ay) * c00 + ax * (1 - ay) * c10 +
                                  (1 - ax) * ay * c01 + ax * ay * c11)
            out.append(acc)
        u, v = out
        missing = ~np.isfinite(u) | ~np.isfinite(v)
        return np.where(missing, 0.0, u), np.where(missing, 0.0, v), missing

    def filled_at(self, lon, lat):
        dx = self.lon[1] - self.lon[0]
        dy = self.lat[1] - self.lat[0]
        i = np.clip(np.rint((lon - self.lon[0]) / dx).astype(np.int64), 0, len(self.lon) - 1)
        j = np.clip(np.rint((lat - self.lat[0]) / dy).astype(np.int64), 0, len(self.lat) - 1)
        return self.filled[j, i]

    def time_mean(self):
        """Ablation (Module 8 Model D): annual-mean field, same grid, one snapshot."""
        with np.errstate(invalid="ignore"):
            um = np.nanmean(self.u, axis=0)[None]
            vm = np.nanmean(self.v, axis=0)[None]
        return CurrentField(self.lon, self.lat, np.array([0.0]), 0.0, um, vm, self.filled,
                            self.provenance + " | annual mean (ablation)", self.label)


def inpaint(field2d, fill_mask, iters=400):
    """Laplace in-painting of NaNs inside fill_mask from finite neighbours."""
    f = field2d.copy()
    known = np.isfinite(f)
    target = fill_mask & ~known
    if not target.any():
        return f
    f[target] = 0.0
    work = np.where(np.isfinite(f), f, 0.0)
    for _ in range(iters):
        p = np.pad(work, 1, mode="edge")
        avg = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]) / 4.0
        work[target] = avg[target]
    f[target] = work[target]
    return f


def load_oscar(policy: str = "fill") -> CurrentField:
    path = RAW / "oscar" / f"oscar_{REFERENCE_YEAR}.nc"
    nc = netcdf_file(path, "r", mmap=False)
    t = nc.variables["time"][:].astype(float)
    lat = nc.variables["latitude"][:].astype(float)
    lon = nc.variables["longitude"][:].astype(float)
    u = nc.variables["u"][:, 0].astype(np.float32)
    v = nc.variables["v"][:, 0].astype(np.float32)
    nc.close()
    t0 = np.datetime64(f"{REFERENCE_YEAR}-01-01T00:00:00", "s").astype(np.int64)
    td = (t - t0) / 86400.0
    keep = td < 366.0
    td, u, v = td[keep], u[keep], v[keep]
    lon = np.where(lon > 180, lon - 360, lon)
    if lat[0] > lat[-1]:
        lat = lat[::-1]
        u = u[:, ::-1]
        v = v[:, ::-1]
    # wet cells on the OSCAR grid (cell centred on each grid point)
    res = float(lat[1] - lat[0])
    ny, nx = len(lat), len(lon)
    land = np.zeros((ny, nx), dtype=bool)
    for r in _ne10m_rings_in_domain():
        land |= rasterize_rings([r], lon[0] - res / 2, lat[0] - res / 2, res, nx, ny)
    wet = ~land
    nan_any = ~np.isfinite(u).all(axis=0)
    filled = wet & nan_any
    if policy == "fill":
        for k in range(len(td)):
            u[k] = inpaint(u[k], wet)
            v[k] = inpaint(v[k], wet)
            u[k][land] = np.where(np.isfinite(u[k][land]), u[k][land], 0.0)
            v[k][land] = np.where(np.isfinite(v[k][land]), v[k][land], 0.0)
    prov = (f"OSCAR third-degree 5-day composite (ESR/JPL), ERDDAP jplOscar, {len(td)} snapshots in "
            f"{REFERENCE_YEAR}; spatial gaps {'in-painted' if policy == 'fill' else 'left missing'}")
    return CurrentField(lon, lat, td, 366.0 if REFERENCE_YEAR % 4 == 0 else 365.0, u, v, filled,
                        prov, "observed-analysis")


def synthetic_field(kind: str = "zero", u0: float = 0.0, v0: float = 0.0) -> CurrentField:
    """Deterministic synthetic fields for tests (explicitly labelled synthetic)."""
    lon = np.arange(DOMAIN["lon_min"] - 1, DOMAIN["lon_max"] + 1.01, 0.5)
    lat = np.arange(DOMAIN["lat_min"] - 1, DOMAIN["lat_max"] + 1.01, 0.5)
    shape = (1, len(lat), len(lon))
    u = np.full(shape, u0, dtype=np.float32)
    v = np.full(shape, v0, dtype=np.float32)
    return CurrentField(lon, lat, np.array([0.0]), 0.0, u, v, np.zeros(shape[1:], bool),
                        f"synthetic {kind} field u={u0} v={v0} m/s", "synthetic")
