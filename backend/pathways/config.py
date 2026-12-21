"""Shared configuration: domain, grid, calendar and scenario parameters.

Every number here is either a property of the input data (cited in DATA_MANIFEST.json)
or an explicitly labelled modelling/scenario choice. Scenario choices are not
calibrated constants; Module 8 varies them.
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"
BUNDLE = ROOT / "data" / "bundle"
SCHEMA_VERSION = "1.0.0"

# Computational domain: Western North Atlantic, Gulf of Mexico and Caribbean.
# Chosen because the accessible current product (OSCAR on NOAA ERDDAP), the reef polygons
# (UNEP-WCMC v4.1), the open turtle telemetry (OBIS, Bonaire) and the drifter archive
# (NOAA GDP) all overlap here. Longitudes are -180..180 throughout the code.
DOMAIN = dict(lon_min=-100.0, lon_max=-30.0, lat_min=5.0, lat_max=45.0)

GRID_RES_DEG = 0.5          # analytical grid for the transport tensor, habitats and exposure
LAND_RES_DEG = 1 / 20       # wet/dry raster used for particle land checks (Natural Earth 10m)
REEF_RES_DEG = 1 / 100      # fine raster used to measure reef/cell intersection areas

EARTH_RADIUS_M = 6_371_008.8  # mean radius (IUGG)

# Calendar: the reference historical-current year.
REFERENCE_YEAR = 2012       # leap year: 366 days
CURRENT_PRODUCT = "OSCAR_v1_third_degree_5day_ERDDAP_jplOscar"


@dataclass
class EmissionConfig:
    n_sources: int = 24                 # Module 1 subset size (spec: 15-30 for the demo)
    max_per_country: int = 4            # geographic diversity rule for the subset
    lam: float = 0.0                    # hydrological influence; 0 = constant daily rate (reference)
    beta: float = 1.0                   # discharge sensitivity (scenario parameter)
    discharge_source: str = "none"     # 'none' (GloFAS unavailable) or 'hypothetical_seasonal'


@dataclass
class TransportConfig:
    particles_per_cohort: int = 48
    horizon_days: int = 180
    dt_hours: float = 2.0
    diffusivity_m2s: float = 10.0       # K, horizontal diffusivity scenario parameter
    seed: int = 20120101
    windage: float = 0.0               # no wind product ingested; not applied
    stokes: bool = False               # no wave product ingested; not applied
    time_mean_currents: bool = False   # ablation: annual-mean velocity field
    snap_max_km: float = 60.0          # reject river outlets farther than this from a wet cell
    scenario_id: str = "reference"


@dataclass
class ReceptorConfig:
    kde_bandwidth_km: float = 50.0
    max_gap_hours: float = 72.0        # do not credit time across longer tracking gaps
    min_individuals: int = 3           # per population; fewer -> receptor flagged insufficient
    reef_buffer_km: float = 20.0       # proximity zone (sensitivity parameter, not a damage radius)
    bootstrap: int = 40
    migration_shift_days: int = 0      # Module 8 hypothetical timing-shift scenario


@dataclass
class OptimizationConfig:
    preventable_fraction: float = 0.6  # alpha: assumed share of leakage addressable (hypothetical)
    # Convex cost tiers (hypothetical resource units per tonne): the first share of a cohort's
    # leakage is cheapest to intercept, deeper prevention costs more. Shares sum to alpha.
    tiers: list = field(default_factory=lambda: [(0.3, 1.0), (0.3, 2.5)])
    annual_cap_share: float | None = None   # optional per-source annual capacity (share of A_i)
    monthly_system_cap_share: float | None = None  # optional shared monthly capacity (share of annual total)
    ccw_percentile: float = 90.0


def as_dict(cfg) -> dict:
    return asdict(cfg)
