"""Module 3 - seasonal, probabilistic marine animal habitat use from telemetry.

H_individual[m, c] = time-weighted (and kernel-smoothed) share of an individual's valid tracked
time in cell c during calendar month m; repeated years of one individual are averaged first.
H_population[m, c] = equal-weight mean over individuals tracked in month m.
Months with no tracked individuals are UNKNOWN (NaN), never zero. H is relative habitat use of
the tracked sample, not abundance or density.

Inputs, in priority order (both handled; whichever exists is used):
1. Mansfield et al. Dryad doi:10.5061/dryad.x95x69ph9 (oceanic-stage juvenile loggerheads and
   green turtles) -- automated download refused by Dryad (HTTP 401/403). If the two files are
   placed in data/raw/mansfield_turtles/ they are ingested with schema auto-detection.
2. OBIS telemetry: "Sea turtle tracking in Bonaire 2003-2011" (Sea Turtle Conservation Bonaire,
   CC BY-NC 4.0), individual organismID present.
Excluded with reason: "Jupiter Inlet Green Turtle Telemetry Study" (acoustic receiver
detections -- positions are receiver locations, not continuous tracks).
"""
from __future__ import annotations

import csv
import glob
import json
from dataclasses import dataclass, field
from datetime import datetime, timezone

import numpy as np

from .config import RAW, ReceptorConfig
from .geo import haversine_km, R_KM
from .grid import OceanGrid
from .io_readers import read_xlsx_rows

MAX_SPEED_KMH = 10.0  # turtles: sustained >~5 km/h is implausible; 10 km/h removes Argos outliers

BONAIRE_ID = "5ab87d96-5ef6-4886-b295-4e08d01ab65a"
JUPITER_ID = "66679686-8047-4c81-a3b6-ea5799fd6a0b"


@dataclass
class Obs:
    species_id: str
    population_id: str
    individual_id: str
    t: float            # epoch seconds UTC
    lat: float
    lon: float
    life_stage: str
    behavioural_state: str
    position_quality: str
    source_dataset: str
    data_provenance: str


def _parse_time(s):
    s = s.strip().replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M", "%m/%d/%Y", "%Y-%m-%d"):
        try:
            d = datetime.fromisoformat(s) if fmt is None else datetime.strptime(s, fmt)
            if d.tzinfo is None:
                d = d.replace(tzinfo=timezone.utc)
            return d.timestamp()
        except ValueError:
            continue
    return None


def load_obis_bonaire(log):
    rows = []
    for p in sorted(glob.glob(str(RAW / "obis_turtles" / f"{BONAIRE_ID}_p*.json"))):
        rows += json.load(open(p))["results"]
    out = []
    for r in rows:
        t = _parse_time(r.get("eventDate", "")) if r.get("eventDate") else None
        if t is None or "/" in r.get("eventDate", ""):
            log["rejected_time"] = log.get("rejected_time", 0) + 1
            continue
        sp = r.get("scientificName")
        out.append(Obs(sp, f"Bonaire tagging 2003-2011 ({sp})", str(r.get("organismID")), t,
                       float(r["decimalLatitude"]), float(r["decimalLongitude"]),
                       r.get("lifeStage") or "not reported", "not reported",
                       str(r.get("coordinateUncertaintyInMeters") or "not reported"),
                       "OBIS " + BONAIRE_ID,
                       f"{r.get('rightsHolder')}; {r.get('license')}"))
    return out


def load_mansfield(log):
    """Ingest Mansfield et al. files if a person has placed them locally (schema auto-detected)."""
    d = RAW / "mansfield_turtles"
    out = []
    csvp = d / "Loggerhead_tracks_interpolated_Mansfield_et_al_2014.csv"
    xl = d / "Mansfield_Cm_NATL_2011-2012_Dryad.xlsx"
    tables = []
    if csvp.exists() and csvp.stat().st_size > 1000:
        with open(csvp, newline="", encoding="utf-8-sig") as fh:
            tables.append(("Caretta caretta", list(csv.reader(fh)), csvp.name))
    if xl.exists() and xl.stat().st_size > 1000:
        tables.append(("Chelonia mydas", read_xlsx_rows(xl), xl.name))
    for sp, rows, name in tables:
        if not rows:
            continue
        hdr = [h.strip().lower() for h in rows[0]]

        def col(*keys):
            for k in keys:
                for i, h in enumerate(hdr):
                    if h == k or h.startswith(k):
                        return i
            return None
        ci, ct = col("id", "turtle", "ptt", "tag"), col("date", "datetime", "time", "timestamp")
        cy, cx = col("lat"), col("lon", "long")
        if None in (ci, ct, cy, cx):
            log.setdefault("schema_unrecognised", []).append(name)
            continue
        for r in rows[1:]:
            try:
                t = _parse_time(r[ct])
                if t is None:
                    raise ValueError
                lon = float(r[cx])
                lon = lon - 360 if lon > 180 else lon
                out.append(Obs(sp, f"Mansfield NATL oceanic-stage juveniles ({sp})", r[ci], t, float(r[cy]), lon,
                               "oceanic-stage juvenile", "not reported", "interpolated" if "interp" in name.lower() else "not reported",
                               "Dryad 10.5061/dryad.x95x69ph9 " + name, "CC0 (Dryad)"))
            except (ValueError, IndexError):
                log["rejected_rows"] = log.get("rejected_rows", 0) + 1
    return out


def quality_filter(obs, log):
    """Coordinate validity, duplicates, implausible-speed fixes (per individual)."""
    obs = [o for o in obs if -90 <= o.lat <= 90 and -180 <= o.lon <= 180]
    obs.sort(key=lambda o: (o.species_id, o.individual_id, o.t))
    out, seen = [], set()
    dup = speed = 0
    last = {}
    for o in obs:
        key = (o.species_id, o.individual_id, o.t)
        if key in seen:
            dup += 1
            continue
        seen.add(key)
        k2 = (o.species_id, o.individual_id)
        if k2 in last:
            p = last[k2]
            hours = (o.t - p.t) / 3600.0
            if hours > 0 and haversine_km(p.lon, p.lat, o.lon, o.lat) / hours > MAX_SPEED_KMH:
                speed += 1
                continue
        last[k2] = o
        out.append(o)
    log["duplicates_removed"] = dup
    log["speed_filtered"] = speed
    return out


def time_weights(ts, max_gap_h):
    """Half the interval to each neighbour, ignoring gaps longer than max_gap (no gap filling)."""
    ts = np.asarray(ts, dtype=float)
    if len(ts) == 1:
        return np.zeros(1)
    g = np.diff(ts) / 3600.0
    ok = g <= max_gap_h
    w = np.zeros(len(ts))
    w[:-1] += np.where(ok, g / 2, 0.0)
    w[1:] += np.where(ok, g / 2, 0.0)
    return w  # hours


def kernel_weights(grid: OceanGrid, lon, lat, h_km):
    """Area-aware Gaussian kernel contributions k_{j,c} for one observation (sum to 1)."""
    if h_km <= 0:
        c = grid.cell_index(lon, lat)
        return (np.array([c]), np.array([1.0])) if c >= 0 else (np.array([], int), np.array([]))
    rad_deg = 4 * h_km / 111.0
    j0 = max(0, int((lat - rad_deg - grid.lat0) / grid.res))
    j1 = min(grid.ny - 1, int((lat + rad_deg - grid.lat0) / grid.res))
    dlon = rad_deg / max(np.cos(np.radians(lat)), 0.2)
    i0 = max(0, int((lon - dlon - grid.lon0) / grid.res))
    i1 = min(grid.nx - 1, int((lon + dlon - grid.lon0) / grid.res))
    if j1 < j0 or i1 < i0:
        return np.array([], int), np.array([])
    J, I = np.mgrid[j0:j1 + 1, i0:i1 + 1]
    d = haversine_km(lon, lat, grid.lon_c[I], grid.lat_c[J])
    K = grid.area_km2[J, I] * np.exp(-d ** 2 / (2 * h_km ** 2))
    s = K.sum()
    if s <= 0:
        return np.array([], int), np.array([])
    return (J * grid.nx + I).ravel(), (K / s).ravel()


@dataclass
class Population:
    receptor_id: str
    species: str
    population_id: str
    life_stage: str
    H: np.ndarray                 # (12, n_cells) NaN rows = unknown month
    n_individuals_month: np.ndarray   # (12,)
    n_individuals: int
    years: list
    tracked_days: float
    land_share: float
    eligible: bool
    flags: list
    individuals: list
    H_boot: np.ndarray | None = None  # (B, 12, n_cells)
    source_dataset: str = ""
    provenance: str = ""


def _month_of(ts):
    return np.array([datetime.fromtimestamp(x, timezone.utc).month for x in ts])


def _year_of(ts):
    return np.array([datetime.fromtimestamp(x, timezone.utc).year for x in ts])


def individual_month_distributions(obs_ind, grid, cfg: ReceptorConfig):
    """Return {month: H vector} for one individual, averaging year-specific distributions."""
    ts = np.array([o.t for o in obs_ind])
    lon = np.array([o.lon for o in obs_ind])
    lat = np.array([o.lat for o in obs_ind])
    w = time_weights(ts, cfg.max_gap_hours)
    months, years = _month_of(ts), _year_of(ts)
    per = {}
    for y in np.unique(years):
        for m in np.unique(months[years == y]):
            sel = np.nonzero((years == y) & (months == m) & (w > 0))[0]
            if len(sel) == 0:
                continue
            acc = np.zeros(grid.n_cells)
            for j in sel:
                cells, k = kernel_weights(grid, lon[j], lat[j], cfg.kde_bandwidth_km)
                acc[cells] += w[j] * k
            tot = w[sel].sum()
            per.setdefault(int(m), []).append(acc / tot)
    out = {m: np.mean(v, axis=0) for m, v in per.items()}
    return out, float(w.sum() / 24.0), sorted(set(int(y) for y in years))


def build_populations(grid: OceanGrid, cfg: ReceptorConfig | None = None, rng_seed=7):
    cfg = cfg or ReceptorConfig()
    log = {}
    obs = load_mansfield(log) + load_obis_bonaire(log)
    obs = quality_filter(obs, log)
    groups = {}
    for o in obs:
        groups.setdefault((o.population_id, o.species_id), {}).setdefault(o.individual_id, []).append(o)
    land_cells = grid.wet_fraction.ravel() == 0
    pops = []
    for (pid, sp), inds in sorted(groups.items()):
        ind_dists, years, tracked = {}, set(), 0.0
        for iid, ob in inds.items():
            d, days, yrs = individual_month_distributions(ob, grid, cfg)
            if d:
                ind_dists[iid] = d
                tracked += days
                years |= set(yrs)
        H = np.full((12, grid.n_cells), np.nan)
        nm = np.zeros(12, int)
        for m in range(1, 13):
            vs = [d[m] for d in ind_dists.values() if m in d]
            nm[m - 1] = len(vs)
            if vs:
                H[m - 1] = np.mean(vs, axis=0)
        n_ind = len(ind_dists)
        flags = []
        eligible = n_ind >= cfg.min_individuals
        if not eligible:
            flags.append(f"insufficient_individuals_{n_ind}_lt_{cfg.min_individuals}")
        unknown = [m + 1 for m in range(12) if nm[m] == 0]
        if unknown:
            flags.append("unknown_months_" + ",".join(map(str, unknown)))
        low = [m + 1 for m in range(12) if 0 < nm[m] < cfg.min_individuals]
        if low:
            flags.append("low_sample_months_" + ",".join(map(str, low)))
        known = ~np.isnan(H[:, 0])
        land_share = float(np.nanmean(H[known][:, land_cells].sum(1))) if known.any() else float("nan")
        first = next(iter(inds.values()))[0]
        rid = "W_" + "".join(ch for ch in (sp.split()[0][:3] + sp.split()[1][:3]).upper()) + "_" + \
              ("MANS" if "Mansfield" in pid else "BON")
        pop = Population(rid, sp, pid, first.life_stage, H, nm, n_ind, sorted(years), tracked,
                         land_share, eligible, flags, sorted(ind_dists), source_dataset=first.source_dataset,
                         provenance=first.data_provenance)
        if eligible and cfg.bootstrap:
            rng = np.random.default_rng(rng_seed)
            ids = list(ind_dists)
            Hb = np.full((cfg.bootstrap, 12, grid.n_cells), np.nan)
            for b in range(cfg.bootstrap):
                pick = rng.choice(len(ids), len(ids), replace=True)
                for m in range(1, 13):
                    vs = [ind_dists[ids[k]][m] for k in pick if m in ind_dists[ids[k]]]
                    if vs:
                        Hb[b, m - 1] = np.mean(vs, axis=0)
            pop.H_boot = Hb
        pops.append(pop)
    log["excluded_datasets"] = {JUPITER_ID: "acoustic receiver detections (receiver positions, not tracks)",
                                "7a6fdadd-0ac3-4ef8-a80b-362526de8229": "rehabilitated animals released in New York (not a wild population)"}
    log["mansfield_status"] = ("ingested" if any("Mansfield" in p.population_id for p in pops) else
                               "not available: Dryad refused automated download; place files in data/raw/mansfield_turtles/")
    log["n_observations_after_qc"] = len(obs)
    return pops, log


def annual_mean_H(pop: Population):
    """Ablation (Module 8 Model B): non-seasonal habitat, mean over known months, same for all."""
    known = ~np.isnan(pop.H[:, 0])
    Hm = np.nanmean(pop.H[known], axis=0)
    out = np.full_like(pop.H, np.nan)
    out[known] = Hm  # keep unknown months unknown
    return out
