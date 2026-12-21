"""Module 1 - spatiotemporal riverine plastic emission model.

Inventory: Meijer et al. (2021, Sci. Adv., doi:10.1126/sciadv.aaz5803), mid-point scenario,
31,819 river outfalls, field `dots_exten` = modelled floating macroplastic emission (t/yr).
These are published MODEL estimates, not measured fluxes.

Temporal allocation (per source i, month m):
    h_im = d_m D_im^beta / sum_k d_k D_ik^beta
    p_im = (1 - lam) d_m / days_in_year + lam h_im
    E_im = A_i p_im
GloFAS discharge requires Copernicus credentials that were not available, so the reference
run uses lam = 0 (constant daily rate). A hypothetical seasonal-discharge profile exists only
for sensitivity analysis and is labelled as such everywhere it is used.
"""
from __future__ import annotations

import calendar
import json
from dataclasses import dataclass

import numpy as np
from scipy import ndimage

from .config import DOMAIN, RAW, REFERENCE_YEAR, EmissionConfig, TransportConfig, as_dict
from .geo import haversine_km
from .grid import land_mask
from .io_readers import read_dbf, read_shp

MEIJER_DOI = "10.6084/m9.figshare.14515590"


def days_in_months(year: int) -> np.ndarray:
    return np.array([calendar.monthrange(year, m)[1] for m in range(1, 13)], dtype=float)


def monthly_fractions(discharge, lam: float, beta: float, year: int):
    """Return (p[12], method, flags). Falls back to constant daily if discharge is unusable."""
    d = days_in_months(year)
    n_days = d.sum()
    uniform = d / n_days
    flags = []
    if not (0.0 <= lam <= 1.0):
        raise ValueError("lambda must lie in [0, 1]")
    if lam == 0.0:
        return uniform, "constant_daily", flags
    if discharge is None:
        flags.append("discharge_missing_fallback_constant_daily")
        return uniform, "constant_daily_fallback", flags
    D = np.asarray(discharge, dtype=float)
    if D.shape != (12,) or not np.all(np.isfinite(D)) or np.any(D < 0):
        flags.append("discharge_invalid_fallback_constant_daily")
        return uniform, "constant_daily_fallback", flags
    if np.all(D == 0):
        flags.append("discharge_all_zero_fallback_constant_daily")
        return uniform, "constant_daily_fallback", flags
    with np.errstate(divide="ignore"):
        Db = np.where(D > 0, D ** beta, 0.0)
    w = d * Db
    h = w / w.sum()
    p = (1 - lam) * uniform + lam * h
    return p, "hydrology_blend", flags


def allocate(A: float, p: np.ndarray) -> np.ndarray:
    """E_im = A_i p_im, with a final renormalisation so sum(E) == A to float precision."""
    E = A * p
    s = E.sum()
    if A > 0 and s > 0:
        E *= A / s
    return E


def hypothetical_discharge_profile(peak_month: int = 9, amplitude: float = 0.6):
    """HYPOTHETICAL sensitivity profile (not observed): one wet-season harmonic."""
    m = np.arange(1, 13)
    return 1.0 + amplitude * np.cos(2 * np.pi * (m - peak_month) / 12.0)


@dataclass
class Source:
    source_id: str
    source_name: str | None
    country: str | None
    latitude: float
    longitude: float
    release_lat: float
    release_lon: float
    snap_km: float
    annual_emission_tonnes: float
    monthly_emission_tonnes: list
    meijer_fid: int
    flags: list


def _atlantic_component():
    """Label the wet raster; return mask of the component containing the open North Atlantic."""
    lm = land_mask()
    lab, _ = ndimage.label(~lm.land)
    j = int((30 - lm.lat0) / lm.res)
    i = int((-50 - lm.lon0) / lm.res)
    return lab == lab[j, i], lm


def _countries():
    geoms = read_shp(RAW / "natural_earth" / "ne_50m_admin_0_countries.shp")
    recs, _ = read_dbf(RAW / "natural_earth" / "ne_50m_admin_0_countries.dbf")
    out = []
    for g, r in zip(geoms, recs):
        if not g:
            continue
        rings = [np.asarray(x) for x in g]
        allp = np.vstack(rings)
        if (allp[:, 0].max() < DOMAIN["lon_min"] - 5 or allp[:, 0].min() > DOMAIN["lon_max"] + 5 or
                allp[:, 1].max() < DOMAIN["lat_min"] - 5 or allp[:, 1].min() > DOMAIN["lat_max"] + 5):
            continue
        out.append((r.get("ADMIN") or r.get("NAME"), r.get("ADM0_A3") or r.get("ISO_A3"), rings))
    return out


def _country_of(lon, lat, countries, max_km=60.0):
    from .geo import ring_contains
    best = (None, None, np.inf)
    for name, iso, rings in countries:
        inside = False
        for r in rings:
            if r[:, 0].min() <= lon <= r[:, 0].max() and r[:, 1].min() <= lat <= r[:, 1].max():
                inside ^= bool(ring_contains(np.array([lon]), np.array([lat]), r)[0])
        if inside:
            return name, iso, 0.0
        for r in rings:
            d = haversine_km(lon, lat, r[:, 0], r[:, 1]).min()
            if d < best[2]:
                best = (name, iso, d)
    if best[2] <= max_km:
        return best[0], best[1], float(best[2])
    return None, None, float(best[2])


def _river_names(max_km=15.0):
    geoms = read_shp(RAW / "natural_earth" / "ne_10m_rivers_lake_centerlines.shp")
    recs, _ = read_dbf(RAW / "natural_earth" / "ne_10m_rivers_lake_centerlines.dbf")
    pts, names = [], []
    for g, r in zip(geoms, recs):
        if not g or not r.get("name"):
            continue
        for part in g:
            for x, y in (part[0], part[-1]):
                if DOMAIN["lon_min"] - 1 <= x <= DOMAIN["lon_max"] + 1 and DOMAIN["lat_min"] - 1 <= y <= DOMAIN["lat_max"] + 1:
                    pts.append((x, y))
                    names.append(r["name"])
    return np.asarray(pts), names, max_km


def _snap(lon, lat, wet_atl, lm, max_km):
    """Nearest wet Atlantic raster cell whose 3x3 neighbourhood is wet (so releases start offshore)."""
    i = int((lon - lm.lon0) / lm.res)
    j = int((lat - lm.lat0) / lm.res)
    ny, nx = wet_atl.shape
    rad = int(np.ceil(max_km / 111.0 / lm.res)) + 2
    j0, j1 = max(0, j - rad), min(ny, j + rad + 1)
    i0, i1 = max(0, i - rad), min(nx, i + rad + 1)
    sub = wet_atl[j0:j1, i0:i1]
    core = ndimage.binary_erosion(sub, structure=np.ones((3, 3)), border_value=1)
    jj, ii = np.nonzero(core)
    if len(jj) == 0:
        return None
    clon = lm.lon0 + (ii + i0 + 0.5) * lm.res
    clat = lm.lat0 + (jj + j0 + 0.5) * lm.res
    d = haversine_km(lon, lat, clon, clat)
    k = int(np.argmin(d))
    if d[k] > max_km:
        return None
    return float(clon[k]), float(clat[k]), float(d[k])


def build_inventory(ecfg: EmissionConfig | None = None, tcfg: TransportConfig | None = None):
    ecfg = ecfg or EmissionConfig()
    tcfg = tcfg or TransportConfig()
    recs, _ = read_dbf(RAW / "meijer2021" / "Meijer2021_midpoint_emissions.dbf")
    pts = read_shp(RAW / "meijer2021" / "Meijer2021_midpoint_emissions.shp")
    A_all = np.array([r["dots_exten"] if r["dots_exten"] is not None else np.nan for r in recs])
    xy = np.array([p if p is not None else (np.nan, np.nan) for p in pts])
    valid_coord = np.isfinite(xy).all(1) & (np.abs(xy[:, 0]) <= 180) & (np.abs(xy[:, 1]) <= 90)
    valid_A = np.isfinite(A_all) & (A_all >= 0)
    global_total = float(np.nansum(np.where(valid_A, A_all, 0)))
    n_invalid = int((~valid_coord | ~valid_A).sum())

    wet_atl, lm = _atlantic_component()
    in_dom = (valid_coord & valid_A & (xy[:, 0] >= DOMAIN["lon_min"]) & (xy[:, 0] <= DOMAIN["lon_max"]) &
              (xy[:, 1] >= DOMAIN["lat_min"]) & (xy[:, 1] <= DOMAIN["lat_max"]))
    idx = np.nonzero(in_dom)[0]
    # keep outlets that snap into the Atlantic-connected water body
    order = idx[np.argsort(-A_all[idx])]
    countries = _countries()
    rpts, rnames, rmax = _river_names()
    atl_total = 0.0
    atl_ids = []
    snaps = {}
    for k in order:
        s = _snap(xy[k, 0], xy[k, 1], wet_atl, lm, tcfg.snap_max_km)
        if s is None:
            continue
        snaps[k] = s
        atl_total += A_all[k]
        atl_ids.append(k)
        if len(atl_ids) > 400:  # only the ~400 largest are candidates; total below uses all
            break
    # domain Atlantic total over ALL outlets (cheap test: snap only those not yet tested)
    atl_total_all = atl_total
    for k in order[len(atl_ids):]:
        if A_all[k] <= 0:
            continue
        s = _snap(xy[k, 0], xy[k, 1], wet_atl, lm, tcfg.snap_max_km)
        if s is not None:
            atl_total_all += A_all[k]

    chosen, per_country = [], {}
    for k in atl_ids:
        name, iso, dkm = _country_of(xy[k, 0], xy[k, 1], countries)
        key = iso or "unknown"
        if per_country.get(key, 0) >= ecfg.max_per_country:
            continue
        per_country[key] = per_country.get(key, 0) + 1
        chosen.append((k, name, iso, dkm))
        if len(chosen) >= ecfg.n_sources:
            break

    year = REFERENCE_YEAR
    disc = hypothetical_discharge_profile() if ecfg.discharge_source == "hypothetical_seasonal" else None
    sources = []
    for rank, (k, cname, iso, dkm) in enumerate(chosen):
        lon, lat = float(xy[k, 0]), float(xy[k, 1])
        A = float(A_all[k])
        p, method, flags = monthly_fractions(disc, ecfg.lam, ecfg.beta, year)
        E = allocate(A, p)
        flags = list(flags) + ["modelled_annual_estimate_not_measured"]
        if ecfg.discharge_source == "hypothetical_seasonal":
            flags.append("HYPOTHETICAL_discharge_profile_not_observed")
        nm = None
        if len(rpts):
            d = haversine_km(lon, lat, rpts[:, 0], rpts[:, 1])
            j = int(np.argmin(d))
            if d[j] <= rmax:
                nm = rnames[j]
                flags.append(f"name_from_natural_earth_match_{d[j]:.1f}km")
        if dkm > 0:
            flags.append(f"country_nearest_polygon_{dkm:.1f}km")
        rlon, rlat, skm = snaps[k]
        flags.append(f"release_snapped_{skm:.1f}km_offshore")
        sources.append(Source(
            source_id=f"MJ{k:05d}", source_name=nm, country=cname, latitude=lat, longitude=lon,
            release_lat=rlat, release_lon=rlon, snap_km=skm, annual_emission_tonnes=A,
            monthly_emission_tonnes=[float(x) for x in E], meijer_fid=int(k), flags=flags))
    sel_total = sum(s.annual_emission_tonnes for s in sources)
    meta = dict(
        dataset="Meijer et al. 2021 mid-point riverine floating macroplastic emissions",
        doi=MEIJER_DOI, paper_doi="10.1126/sciadv.aaz5803", field="dots_exten", units="tonnes/year",
        crs="WGS84 geographic (from .prj)", n_outfalls_global=len(recs), n_invalid_records=n_invalid,
        global_total_tonnes=global_total, domain_atlantic_total_tonnes=float(atl_total_all),
        selected_total_tonnes=float(sel_total),
        coverage_of_global=float(sel_total / global_total),
        coverage_of_domain=float(sel_total / atl_total_all) if atl_total_all else None,
        selection_rule=f"largest {ecfg.n_sources} Atlantic-draining outlets in domain, at most "
                       f"{ecfg.max_per_country} per country",
        temporal_allocation="constant_daily" if ecfg.lam == 0 else "hydrology_blend",
        scenario_parameters=dict(lam=ecfg.lam, beta=ecfg.beta, discharge_source=ecfg.discharge_source,
                                 year=year, days_in_year=int(days_in_months(year).sum())),
        discharge_status="GloFAS historical (EWDS) requires a Copernicus account and API key: not acquired",
    )
    return sources, meta


def inventory_records(sources, meta):
    """Machine-readable inventory (Module 1 required outputs)."""
    out = []
    for s in sources:
        out.append(dict(
            source_id=s.source_id, source_name=s.source_name, river_name=s.source_name,
            country=s.country, country_of_outlet=s.country, latitude=s.latitude, longitude=s.longitude,
            release_latitude=s.release_lat, release_longitude=s.release_lon,
            annual_emission_tonnes=s.annual_emission_tonnes,
            monthly_emission_tonnes=s.monthly_emission_tonnes,
            emission_reference_period="Meijer et al. 2021 model (input data c. 2015)",
            emission_data_provenance=f"doi:{MEIJER_DOI} feature FID {s.meijer_fid}",
            provenance_id="meijer2021",
            temporal_allocation_method=meta["temporal_allocation"],
            hydrological_matching_quality="not_matched (no discharge data acquired)",
            scenario_parameters=meta["scenario_parameters"],
            coverage_status="modelled",
            data_quality_flags=s.flags))
    return out
