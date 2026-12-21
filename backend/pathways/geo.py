"""Spherical geometry and rasterisation helpers (numpy only)."""
from __future__ import annotations

import numpy as np

from .config import EARTH_RADIUS_M

R_KM = EARTH_RADIUS_M / 1000.0


def wrap_lon(lon):
    """Wrap longitudes to [-180, 180)."""
    return (np.asarray(lon) + 180.0) % 360.0 - 180.0


def haversine_km(lon1, lat1, lon2, lat2):
    lon1, lat1, lon2, lat2 = map(np.radians, (lon1, lat1, lon2, lat2))
    dlon = lon2 - lon1
    dlat = lat2 - lat1
    a = np.sin(dlat / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin(dlon / 2) ** 2
    return 2 * R_KM * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def cell_area_km2(lat_south, lat_north, dlon_deg):
    """Exact area of a latitude-longitude cell on a sphere (equal-area formula)."""
    return (R_KM ** 2) * np.radians(dlon_deg) * np.abs(
        np.sin(np.radians(lat_north)) - np.sin(np.radians(lat_south)))


def ring_contains(xs, ys, ring):
    """Even-odd point-in-polygon for arrays of points against one ring."""
    ring = np.asarray(ring, dtype=float)
    x0, y0 = ring[:, 0], ring[:, 1]
    x1, y1 = np.roll(x0, -1), np.roll(y0, -1)
    keep = y0 != y1
    x0, y0, x1, y1 = x0[keep], y0[keep], x1[keep], y1[keep]
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    flat_x, flat_y = xs.ravel(), ys.ravel()
    inside = np.zeros(flat_x.shape, dtype=bool)
    step = max(1, 2_000_000 // max(len(x0), 1))
    for s in range(0, len(flat_x), step):
        px = flat_x[s:s + step, None]
        py = flat_y[s:s + step, None]
        cond = (y0 > py) != (y1 > py)
        with np.errstate(divide="ignore", invalid="ignore"):
            xint = x0 + (py - y0) * (x1 - x0) / (y1 - y0)
        inside[s:s + step] = (np.count_nonzero(cond & (px < xint), axis=1) % 2) == 1
    return inside.reshape(xs.shape)


def rasterize_rings(rings, lon0, lat0, res, nx, ny, out=None, value=True):
    """Scanline rasterisation (even-odd over all rings) of polygon rings onto a grid.

    Grid cell (j, i) has centre lon0 + (i+0.5)*res, lat0 + (j+0.5)*res (row 0 = south).
    Writes `value` into `out` where the cell centre is inside. Returns out.
    """
    if out is None:
        out = np.zeros((ny, nx), dtype=bool)
    # collect edges
    edges = []
    for ring in rings:
        r = np.asarray(ring, dtype=float)
        if len(r) < 3:
            continue
        a = r
        b = np.roll(r, -1, axis=0)
        edges.append(np.column_stack([a, b]))
    if not edges:
        return out
    E = np.vstack(edges)
    E = E[E[:, 1] != E[:, 3]]
    if len(E) == 0:
        return out
    ymin = np.minimum(E[:, 1], E[:, 3])
    ymax = np.maximum(E[:, 1], E[:, 3])
    j0 = max(0, int(np.floor((ymin.min() - lat0) / res - 0.5)))
    j1 = min(ny - 1, int(np.ceil((ymax.max() - lat0) / res - 0.5)))
    for j in range(j0, j1 + 1):
        yc = lat0 + (j + 0.5) * res
        sel = (ymin <= yc) & (ymax > yc)
        if not sel.any():
            continue
        e = E[sel]
        t = (yc - e[:, 1]) / (e[:, 3] - e[:, 1])
        xi = np.sort(e[:, 0] + t * (e[:, 2] - e[:, 0]))
        for k in range(0, len(xi) - 1, 2):
            i0 = int(np.ceil((xi[k] - lon0) / res - 0.5))
            i1 = int(np.floor((xi[k + 1] - lon0) / res - 0.5))
            i0 = max(i0, 0)
            i1 = min(i1, nx - 1)
            if i1 >= i0:
                out[j, i0:i1 + 1] = value
    return out


def ring_area_km2(ring):
    """Approximate spherical polygon area (km^2) of a lon/lat ring (small-polygon formula)."""
    r = np.radians(np.asarray(ring, dtype=float))
    lon, lat = r[:, 0], r[:, 1]
    lon2, lat2 = np.roll(lon, -1), np.roll(lat, -1)
    s = np.sum((lon2 - lon) * (2 + np.sin(lat) + np.sin(lat2)))
    return abs(s) * R_KM ** 2 / 2.0
