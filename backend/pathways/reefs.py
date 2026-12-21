"""Module 4 - stationary ecosystem receptors (warm-water coral reefs).

Geometry: UNEP-WCMC Global Distribution of Coral Reefs v4.1 (WCMC008), polygons queried from
the UNEP-WCMC ArcGIS FeatureServer for the domain. Mapped reef extent is NOT living coral
cover. Licence: UNEP-WCMC general data licence (non-commercial use with attribution;
redistribution of the data requires permission) -- kept locally, never published.

Receptor grouping: Marine Ecoregions of the World (Spalding et al. 2007, UNEP-WCMC WCMC036),
an authoritative biogeographic classification; each reef polygon is assigned to the ecoregion
containing its centroid (nearest ecoregion if the centroid falls outside the simplified MEOW
polygons). No regional boundaries are invented.

Areas:
* Reef polygons are rasterised on a 1/100 deg grid; per-receptor union (overlapping polygons
  are not double counted); sub-cell areas are exact spherical areas.
* A[j,c] = reef area of receptor j inside analytical cell c (km^2); F[j,c] = A[j,c]/ocean_area[c],
  capped at 1 with a flag (where the Natural Earth coastline classifies reef flats as land).
* Proximity zone: reef raster dilated by b km and intersected with the 1/20 deg ocean mask;
  a separate receptor ("_BUF"), never added to the footprint receptor.
"""
from __future__ import annotations

import glob
import json
from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage

from .config import DOMAIN, RAW, REEF_RES_DEG, ReceptorConfig
from .geo import cell_area_km2, rasterize_rings, ring_contains, haversine_km, ring_area_km2
from .grid import OceanGrid, land_mask


ATLANTIC_REALMS = ("Tropical Atlantic", "Temperate Northern Atlantic")
# Reefs in Pacific ecoregions lie outside the Atlantic water body that the modelled river
# sources drain into; they are excluded (not evaluated) rather than reported as zero exposure.


@dataclass
class ReefReceptor:
    receptor_id: str
    receptor_name: str
    habitat_type: str
    kind: str                      # 'footprint' | 'proximity'
    region: str
    area_km2: float                # union mapped area (footprint) or ocean buffer area
    dataset_area_km2: float        # sum of the dataset's own gis_area_k (overlaps not removed)
    n_polygons: int
    cells: np.ndarray              # flat cell ids
    A_cells: np.ndarray            # km^2 in each cell
    F_cells: np.ndarray            # fraction of cell ocean area
    unreachable_km2: float         # reef area in cells with zero modelled ocean area
    capped_cells: int
    flags: list
    outline: list = field(default_factory=list)   # simplified display rings
    source_dataset: str = "UNEP-WCMC WCMC008 Global Distribution of Coral Reefs v4.1"
    vulnerability_weight: float = 1.0
    protected_status: str = "not evaluated (WDPA not ingested)"


def _load_reef_features():
    feats = []
    for p in sorted(glob.glob(str(RAW / "unep_wcmc_reefs" / "reefs_*.geojson"))):
        feats += json.load(open(p))["features"]
    seen, out = set(), []
    for f in feats:
        oid = f["properties"].get("objectid")
        if oid in seen:
            continue
        seen.add(oid)
        out.append(f)
    return out


def _polys(geom):
    if geom is None:
        return []
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return geom["coordinates"]
    return []


def _load_meow():
    d = json.load(open(RAW / "meow" / "meow_domain.geojson"))
    out = []
    for f in d["features"]:
        if f["properties"].get("realm") not in ATLANTIC_REALMS:
            continue
        out.append((f["properties"]["ecoregion"], f["properties"]["provinc"],
                    [[np.asarray(r) for r in poly] for poly in _polys(f["geometry"])]))
    return out


def _ecoregion_of(lon, lat, meow):
    for name, prov, polys in meow:
        for poly in polys:
            inside = False
            for r in poly:
                inside ^= bool(ring_contains(np.array([lon]), np.array([lat]), r)[0])
            if inside:
                return name, prov, 0.0
    best = (None, None, np.inf)
    for name, prov, polys in meow:
        for poly in polys:
            d = haversine_km(lon, lat, poly[0][:, 0], poly[0][:, 1]).min()
            if d < best[2]:
                best = (name, prov, d)
    return best


def _slug(name):
    return "".join(ch for ch in name.upper() if ch.isalnum())[:10]


def build_reefs(grid: OceanGrid, cfg: ReceptorConfig | None = None):
    cfg = cfg or ReceptorConfig()
    feats = _load_reef_features()
    meow = _load_meow()
    res = REEF_RES_DEG
    lon0, lat0 = DOMAIN["lon_min"], DOMAIN["lat_min"]
    nx = int(round((DOMAIN["lon_max"] - lon0) / res))
    ny = int(round((DOMAIN["lat_max"] - lat0) / res))
    label = np.zeros((ny, nx), dtype=np.int16)
    regions, names, conflicts, tiny, excluded = {}, [], 0, 0, 0
    extra = {}  # eco -> per-cell exact area of sub-pixel fragments (km^2)
    per_region_area, per_region_n, outlines = {}, {}, {}
    for f in feats:
        polys = _polys(f["geometry"])
        if not polys:
            continue
        pts = np.vstack([np.asarray(p[0]) for p in polys])
        cx, cy = float(pts[:, 0].mean()), float(pts[:, 1].mean())
        eco, prov, dkm = _ecoregion_of(cx, cy, meow)
        if eco is None or dkm > 50:
            excluded += 1
            continue
        if eco not in regions:
            regions[eco] = len(regions) + 1
            names.append((eco, prov))
        lab = regions[eco]
        per_region_area[eco] = per_region_area.get(eco, 0.0) + float(f["properties"].get("gis_area_k") or 0.0)
        per_region_n[eco] = per_region_n.get(eco, 0) + 1
        for poly in polys:
            rings = [np.asarray(r) for r in poly]
            outer = rings[0]
            w = outer[:, 0].max() - outer[:, 0].min()
            hgt = outer[:, 1].max() - outer[:, 1].min()
            if w < res and hgt < res:
                # sub-pixel fragment: add its exact spherical area to the analytical cell
                tiny += 1
                a = ring_area_km2(outer) - sum(ring_area_km2(r) for r in rings[1:])
                c = int(grid.cell_index(outer[:, 0].mean(), outer[:, 1].mean()))
                if c >= 0:
                    ii = int((outer[0, 0] - lon0) / res)
                    jj = int((outer[0, 1] - lat0) / res)
                    if 0 <= ii < nx and 0 <= jj < ny and label[jj, ii] == lab:
                        continue  # already inside a rasterised polygon of this receptor
                    extra.setdefault(eco, {}).setdefault(c, 0.0)
                    extra[eco][c] += max(a, 0.0)
                continue
            i0 = max(0, int((outer[:, 0].min() - lon0) / res) - 1)
            i1 = min(nx, int((outer[:, 0].max() - lon0) / res) + 2)
            j0 = max(0, int((outer[:, 1].min() - lat0) / res) - 1)
            j1 = min(ny, int((outer[:, 1].max() - lat0) / res) + 2)
            if i1 <= i0 or j1 <= j0:
                continue
            sub = rasterize_rings(rings, lon0 + i0 * res, lat0 + j0 * res, res, i1 - i0, j1 - j0)
            if not sub.any():
                tiny += 1
                a = ring_area_km2(outer) - sum(ring_area_km2(r) for r in rings[1:])
                c = int(grid.cell_index(outer[:, 0].mean(), outer[:, 1].mean()))
                if c >= 0:
                    extra.setdefault(eco, {}).setdefault(c, 0.0)
                    extra[eco][c] += max(a, 0.0)
                continue
            blk = label[j0:j1, i0:i1]
            conflicts += int(((blk != 0) & (blk != lab) & sub).sum())
            blk[sub & (blk == 0)] = lab
            if len(outer) > 3:
                step = max(1, len(outer) // 60)
                outlines.setdefault(eco, []).append(np.round(outer[::step], 3).tolist())
    # sub-pixel areas
    lat_edges = lat0 + np.arange(ny + 1) * res
    px_area = cell_area_km2(lat_edges[:-1], lat_edges[1:], res)  # per fine row
    k = int(round(grid.res / res))
    ocean_area = grid.ocean_area_km2.ravel()
    lm = land_mask()
    kl = int(round(lm.res / res))
    receptors = []
    for eco, lab in regions.items():
        m = label == lab
        A = (m * px_area[:, None]).reshape(grid.ny, k, grid.nx, k).sum(axis=(1, 3)).ravel()
        for c, a in extra.get(eco, {}).items():
            A[c] += a
        cells = np.nonzero(A > 0)[0]
        Ac = A[cells]
        oa = ocean_area[cells]
        with np.errstate(divide="ignore", invalid="ignore"):
            F = np.where(oa > 0, Ac / oa, 0.0)
        capped = int((F > 1).sum())
        F = np.minimum(F, 1.0)
        unreachable = float(Ac[oa <= 0].sum())
        prov = dict(names)[eco]
        flags = []
        if capped:
            flags.append(f"F_capped_at_1_in_{capped}_cells")
        if unreachable > 0:
            flags.append(f"{unreachable:.1f}km2_in_cells_without_modelled_ocean")
        rid = "R_" + _slug(eco)
        receptors.append(ReefReceptor(rid, f"Coral reefs - {eco}", "coral_reef", "footprint", prov,
                                      float(Ac.sum()), per_region_area.get(eco, 0.0), per_region_n[eco],
                                      cells, Ac, F, unreachable, capped, flags,
                                      outlines.get(eco, [])[:400]))
        # proximity zone at the land-mask resolution, ocean only
        mc = m.reshape(lm.land.shape[0], kl, lm.land.shape[1], kl).any(axis=(1, 3))
        buf = np.zeros_like(mc)
        band = 5.0
        for b0 in np.arange(DOMAIN["lat_min"], DOMAIN["lat_max"], band):
            rows = slice(int((b0 - lat0) / lm.res), int((b0 + band - lat0) / lm.res))
            if not mc[max(0, rows.start - 20):rows.stop + 20].any():
                continue
            latc = b0 + band / 2
            ry = cfg.reef_buffer_km / (111.32 * lm.res)
            rx = cfg.reef_buffer_km / (111.32 * np.cos(np.radians(latc)) * lm.res)
            Ry, Rx = int(np.ceil(ry)), int(np.ceil(rx))
            yy, xx = np.mgrid[-Ry:Ry + 1, -Rx:Rx + 1]
            st = (yy / ry) ** 2 + (xx / rx) ** 2 <= 1.0
            pad = Ry + 1
            r0, r1 = max(0, rows.start - pad), min(mc.shape[0], rows.stop + pad)
            dil = ndimage.binary_dilation(mc[r0:r1], structure=st)
            buf[rows] |= dil[rows.start - r0:rows.stop - r0]
        buf &= ~lm.land
        lat_e = lm.lat0 + np.arange(lm.land.shape[0] + 1) * lm.res
        pxa = cell_area_km2(lat_e[:-1], lat_e[1:], lm.res)
        kk = int(round(grid.res / lm.res))
        Ab = (buf * pxa[:, None]).reshape(grid.ny, kk, grid.nx, kk).sum(axis=(1, 3)).ravel()
        bc = np.nonzero(Ab > 0)[0]
        with np.errstate(divide="ignore", invalid="ignore"):
            Fb = np.minimum(np.where(ocean_area[bc] > 0, Ab[bc] / ocean_area[bc], 0.0), 1.0)
        receptors.append(ReefReceptor(rid + "_BUF", f"Waters within {cfg.reef_buffer_km:g} km of reefs - {eco}",
                                      "coral_reef_proximity", "proximity", prov, float(Ab[bc].sum()),
                                      per_region_area.get(eco, 0.0), per_region_n[eco], bc, Ab[bc], Fb, 0.0, 0,
                                      [f"buffer_{cfg.reef_buffer_km:g}km_sensitivity_parameter"]))
    log = dict(n_polygons=len(feats), n_regions=len(regions), subpixel_fragments_exact_area=tiny,
               excluded_non_atlantic_polygons=excluded,
               overlap_conflict_pixels=conflicts,
               dataset_area_km2=float(sum(per_region_area.values())),
               rasterised_union_area_km2=float(sum(r.area_km2 for r in receptors if r.kind == "footprint")))
    return receptors, log
