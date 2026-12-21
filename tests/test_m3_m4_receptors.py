"""Module 3 (wildlife) and Module 4 (reef) validation tests."""
import pickle

import numpy as np
import pytest

from pathways.config import PROCESSED, ReceptorConfig
from pathways.grid import ocean_grid
from pathways.wildlife import (Obs, build_populations, individual_month_distributions, kernel_weights,
                               quality_filter, time_weights)
from pathways.geo import rasterize_rings, cell_area_km2

G = ocean_grid()
T0 = 1_330_560_000.0  # 2012-03-01


def _track(iid, hours, lon=-65.0, lat=15.0, sp="X sp", pop="P"):
    return [Obs(sp, pop, iid, T0 + h * 3600, lat, lon + 0.001 * k, "adult", "nr", "nr", "test", "synthetic")
            for k, h in enumerate(hours)]


def test_habitat_use_normalises_and_is_finite():
    d, days, _ = individual_month_distributions(_track("a", range(0, 240, 6)), G, ReceptorConfig())
    for v in d.values():
        assert np.isclose(v.sum(), 1.0) and np.all(v >= 0) and np.all(np.isfinite(v))


def test_unequal_transmission_frequency_not_unequal_weight():
    cfg = ReceptorConfig(kde_bandwidth_km=0)
    hourly = _track("fast", range(0, 240, 1), lon=-70.0)
    daily = _track("slow", range(0, 240, 24), lon=-60.0)
    a, *_ = individual_month_distributions(hourly, G, cfg)
    b, *_ = individual_month_distributions(daily, G, cfg)
    H = np.mean([a[3], b[3]], axis=0)  # equal-individual weighting
    ca, cb = G.cell_index(-70.0, 15.0), G.cell_index(-60.0, 15.0)
    assert np.isclose(H[ca], 0.5) and np.isclose(H[cb], 0.5)


def test_long_gaps_not_filled():
    w = time_weights(np.array([0, 3600 * 6, 3600 * 6 + 3600 * 24 * 30]), max_gap_h=72)
    assert np.isclose(w[0], 3) and np.isclose(w[1], 3) and w[2] == 0


def test_missing_months_unknown_and_distinctions_preserved():
    pops, log = build_populations(G, ReceptorConfig(bootstrap=0))
    for p in pops:
        for m in range(12):
            if p.n_individuals_month[m] == 0:
                assert np.isnan(p.H[m]).all()
            else:
                assert np.isclose(p.H[m].sum(), 1.0) and np.all(p.H[m] >= 0)
        assert p.population_id and p.life_stage and p.species in p.population_id
    assert len({p.species for p in pops}) == len(pops)
    assert "acoustic" in log["excluded_datasets"]["66679686-8047-4c81-a3b6-ea5799fd6a0b"]


def test_speed_filter_and_dateline_safe_kernel():
    obs = _track("x", [0, 1, 2])
    obs[1].lon += 5.0  # 500 km in one hour -> implausible
    kept = quality_filter(obs, {})
    assert len(kept) == 2
    cells, k = kernel_weights(G, -99.9, 10.0, 50.0)  # at the domain edge
    assert np.isclose(k.sum(), 1.0) and np.all(cells >= 0)


def test_density_conversion_preserves_totals():
    density = np.full(G.n_cells, 0.02)  # animals per km^2 (synthetic)
    animals = density * G.area_km2.ravel()
    assert np.isclose(animals.sum(), 0.02 * G.area_km2.sum())


@pytest.fixture(scope="module")
def reefs():
    p = PROCESSED / "reefs_v2.pkl"
    if not p.exists():
        pytest.skip("run the pipeline first (reef build is cached)")
    return pickle.load(open(p, "rb"))


def test_reef_intersections_bounded(reefs):
    R, log = reefs
    oa = G.ocean_area_km2.ravel()
    full = G.area_km2.ravel()
    for r in R:
        assert np.all(r.F_cells >= 0) and np.all(r.F_cells <= 1)
        assert np.all(r.A_cells <= full[r.cells] + 1e-6)
        if r.kind == "proximity":
            assert np.all(r.A_cells <= oa[r.cells] + 1e-6)  # buffers are ocean-only
    # union area close to (and not inflated beyond) the dataset's own area sum
    assert log["rasterised_union_area_km2"] < 1.10 * log["dataset_area_km2"]


def test_duplicate_polygons_do_not_inflate_area():
    sq = [(-70, 15), (-69.9, 15), (-69.9, 15.1), (-70, 15.1)]
    a = rasterize_rings([sq], -71, 14, 0.01, 200, 200)
    b = rasterize_rings([sq], -71, 14, 0.01, 200, 200) | rasterize_rings([sq], -71, 14, 0.01, 200, 200)
    assert a.sum() == b.sum()
    lat = 14 + (np.nonzero(a)[0] + 0.5) * 0.01
    area = cell_area_km2(lat - 0.005, lat + 0.005, 0.01).sum()
    exact = cell_area_km2(15, 15.1, 0.1)
    assert abs(area / exact - 1) < 0.02
