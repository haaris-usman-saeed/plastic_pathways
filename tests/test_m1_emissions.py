"""Module 1 validation tests (spec items 1-8)."""
import numpy as np
import pytest

from pathways.emissions import (allocate, build_inventory, days_in_months, hypothetical_discharge_profile,
                                inventory_records, monthly_fractions)
from pathways.config import EmissionConfig

D = np.array([5, 7, 9, 20, 40, 60, 55, 30, 18, 10, 6, 4], float)


@pytest.mark.parametrize("lam,beta", [(0, 1), (0.3, 0.5), (0.6, 1.0), (1.0, 2.0)])
@pytest.mark.parametrize("year", [2011, 2012])
def test_monthly_sums_to_annual_finite_nonnegative(lam, beta, year):
    p, _, _ = monthly_fractions(D, lam, beta, year)
    E = allocate(1200.0, p)
    assert np.isclose(E.sum(), 1200.0, rtol=0, atol=1e-9)
    assert np.all(np.isfinite(E)) and np.all(E >= 0)


@pytest.mark.parametrize("year", [2011, 2012])
def test_lambda_zero_is_constant_daily_rate(year):
    p, method, _ = monthly_fractions(D, 0.0, 1.0, year)
    rate = allocate(3660.0, p) / days_in_months(year)
    assert method == "constant_daily"
    assert np.allclose(rate, rate[0])
    assert days_in_months(year).sum() == (366 if year == 2012 else 365)


def test_hydrology_redistributes_without_changing_mass():
    p0, _, _ = monthly_fractions(D, 0.0, 1.0, 2012)
    p1, m, _ = monthly_fractions(D, 0.6, 1.0, 2012)
    assert m == "hydrology_blend"
    assert not np.allclose(p0, p1)
    assert np.isclose(allocate(500, p1).sum(), 500)
    assert np.argmax(p1) == np.argmax(D * days_in_months(2012))


def test_zero_emission_source_stays_zero():
    p, _, _ = monthly_fractions(D, 0.6, 1.0, 2012)
    assert np.all(allocate(0.0, p) == 0)


@pytest.mark.parametrize("bad", [None, [np.nan] * 12, [-1] * 12, [0] * 12, [1, 2, 3]])
def test_missing_or_invalid_discharge_falls_back_documented(bad):
    p, method, flags = monthly_fractions(bad, 0.6, 1.0, 2012)
    assert method == "constant_daily_fallback"
    assert flags and "fallback" in flags[0]
    assert np.allclose(p, days_in_months(2012) / 366)


def test_invalid_lambda_rejected():
    with pytest.raises(ValueError):
        monthly_fractions(D, 1.5, 1.0, 2012)


def test_inventory_reproducible_and_provenance_survives():
    a, ma = build_inventory(EmissionConfig(n_sources=10))
    b, mb = build_inventory(EmissionConfig(n_sources=10))
    assert [s.source_id for s in a] == [s.source_id for s in b]
    assert [s.monthly_emission_tonnes for s in a] == [s.monthly_emission_tonnes for s in b]
    recs = inventory_records(a, ma)
    for s, r in zip(a, recs):
        assert r["source_id"] == s.source_id and str(s.meijer_fid) in r["emission_data_provenance"]
        assert np.isclose(sum(r["monthly_emission_tonnes"]), r["annual_emission_tonnes"])
        for k in ("source_id", "source_name", "country", "latitude", "longitude", "annual_emission_tonnes",
                  "monthly_emission_tonnes", "emission_data_provenance", "temporal_allocation_method",
                  "hydrological_matching_quality", "scenario_parameters", "data_quality_flags"):
            assert k in r
    assert 0 < ma["coverage_of_domain"] <= 1 and ma["coverage_of_global"] < ma["coverage_of_domain"]


def test_hypothetical_profile_is_labelled():
    s, _ = build_inventory(EmissionConfig(n_sources=3, lam=0.6, discharge_source="hypothetical_seasonal"))
    assert all(any("HYPOTHETICAL" in f for f in x.flags) for x in s)
    assert hypothetical_discharge_profile().min() > 0
