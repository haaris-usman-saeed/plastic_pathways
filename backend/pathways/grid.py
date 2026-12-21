"""Analytical ocean grid and wet/dry mask (shared by Modules 2-8)."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

import numpy as np

from .config import DOMAIN, GRID_RES_DEG, LAND_RES_DEG, RAW
from .geo import cell_area_km2, rasterize_rings
from .io_readers import read_shp


@dataclass
class LandMask:
    lon0: float
    lat0: float
    res: float
    land: np.ndarray            # (ny, nx) bool, row 0 = south
    source: str

    def is_land(self, lon, lat):
        i = np.floor((lon - self.lon0) / self.res).astype(np.int64)
        j = np.floor((lat - self.lat0) / self.res).astype(np.int64)
        ny, nx = self.land.shape
        inside = (i >= 0) & (i < nx) & (j >= 0) & (j < ny)
        out = np.zeros(np.shape(lon), dtype=bool)
        out[inside] = self.land[j[inside], i[inside]]
        return out


@dataclass
class OceanGrid:
    lon0: float
    lat0: float
    res: float
    nx: int
    ny: int
    lon_c: np.ndarray           # (nx,) cell-centre longitudes
    lat_c: np.ndarray           # (ny,)
    area_km2: np.ndarray        # (ny, nx) full spherical cell area
    wet_fraction: np.ndarray    # (ny, nx) 0..1 from the land raster
    ocean_area_km2: np.ndarray  # (ny, nx) area * wet_fraction

    @property
    def n_cells(self):
        return self.nx * self.ny

    def cell_index(self, lon, lat):
        """Flat cell id (row-major, row 0 = south); -1 outside the grid."""
        i = np.floor((np.asarray(lon) - self.lon0) / self.res).astype(np.int64)
        j = np.floor((np.asarray(lat) - self.lat0) / self.res).astype(np.int64)
        ok = (i >= 0) & (i < self.nx) & (j >= 0) & (j < self.ny)
        return np.where(ok, j * self.nx + i, -1)

    def to_records(self):
        """cell_id, latitude, longitude, ocean_area_km2, wet_fraction, validity_status."""
        recs = []
        for j in range(self.ny):
            for i in range(self.nx):
                wf = float(self.wet_fraction[j, i])
                recs.append(dict(cell_id=j * self.nx + i, latitude=float(self.lat_c[j]),
                                 longitude=float(self.lon_c[i]),
                                 ocean_area_km2=float(self.ocean_area_km2[j, i]),
                                 wet_fraction=wf,
                                 validity_status="land" if wf == 0 else ("coastal" if wf < 1 else "ocean")))
        return recs


def _ne10m_rings_in_domain(pad=1.0):
    geoms = read_shp(RAW / "natural_earth" / "ne_10m_land.shp")
    rings = []
    for g in geoms:
        if not g:
            continue
        for ring in g:
            r = np.asarray(ring)
            if (r[:, 0].max() < DOMAIN["lon_min"] - pad or r[:, 0].min() > DOMAIN["lon_max"] + pad or
                    r[:, 1].max() < DOMAIN["lat_min"] - pad or r[:, 1].min() > DOMAIN["lat_max"] + pad):
                continue
            rings.append(r)
    return rings


@lru_cache(maxsize=4)
def land_mask(res: float = LAND_RES_DEG) -> LandMask:
    lon0, lat0 = DOMAIN["lon_min"], DOMAIN["lat_min"]
    nx = int(round((DOMAIN["lon_max"] - lon0) / res))
    ny = int(round((DOMAIN["lat_max"] - lat0) / res))
    land = np.zeros((ny, nx), dtype=bool)
    # Even-odd over all rings at once would let separate islands cancel; rasterise per polygon ring
    # (Natural Earth land has no holes that matter at this resolution; lakes are separate layers).
    for r in _ne10m_rings_in_domain():
        part = rasterize_rings([r], lon0, lat0, res, nx, ny)
        land |= part
    return LandMask(lon0, lat0, res, land, "Natural Earth 10m land v5 (rasterised at %.3f deg)" % res)


@lru_cache(maxsize=2)
def ocean_grid(res: float = GRID_RES_DEG) -> OceanGrid:
    lm = land_mask()
    lon0, lat0 = DOMAIN["lon_min"], DOMAIN["lat_min"]
    nx = int(round((DOMAIN["lon_max"] - lon0) / res))
    ny = int(round((DOMAIN["lat_max"] - lat0) / res))
    k = int(round(res / lm.res))
    # ocean area = sum of exact spherical areas of wet sub-pixels (latitude-weighted)
    fe = lm.lat0 + np.arange(lm.land.shape[0] + 1) * lm.res
    px = cell_area_km2(fe[:-1], fe[1:], lm.res)
    ocean = ((~lm.land) * px[:, None]).reshape(ny, k, nx, k).sum(axis=(1, 3))
    lat_edges = lat0 + np.arange(ny + 1) * res
    area_row = cell_area_km2(lat_edges[:-1], lat_edges[1:], res)
    area = np.repeat(area_row[:, None], nx, axis=1)
    wet = np.clip(ocean / area, 0, 1)
    return OceanGrid(lon0, lat0, res, nx, ny,
                     lon0 + (np.arange(nx) + 0.5) * res, lat0 + (np.arange(ny) + 0.5) * res,
                     area, wet, ocean)
