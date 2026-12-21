"""Module 2 validation tests (spec items 1-11)."""
from dataclasses import replace

import numpy as np
import pytest

from pathways.config import TransportConfig
from pathways.currents import CurrentField, synthetic_field, inpaint
from pathways.emissions import Source
from pathways.geo import haversine_km
from pathways.grid import LandMask, land_mask, ocean_grid
from pathways.transport import (BEACHED, FLOATING, OUTSIDE, make_cohorts, mass_report, run_transport,
                                step_particles, wrap_lon)
from pathways.validation import tensor_convergence

DOM = dict(lon_min=-100.0, lon_max=-30.0, lat_min=5.0, lat_max=45.0)


def _src(lon=-50.0, lat=25.0, monthly=None):
    monthly = monthly if monthly is not None else [10.0] * 12
    return Source("T1", None, None, lat, lon, lat, lon, 0.0, float(sum(monthly)), monthly, 0, [])


def test_zero_current_zero_diffusion_stationary():
    f = synthetic_field("zero")
    lon, lat = np.array([-50.0, -60.0]), np.array([25.0, 30.0])
    rng = np.random.default_rng(0)
    nl, nt, st, *_ = step_particles(lon, lat, 0.0, f, None, 3600.0, 0.0, rng)
    assert np.allclose(nl, lon) and np.allclose(nt, lat) and np.all(st == FLOATING)


def test_constant_current_matches_analytical():
    u, v = 0.5, 0.2
    f = synthetic_field("constant", u, v)
    lon, lat = np.array([-50.0]), np.array([20.0])
    rng = np.random.default_rng(0)
    dt = 3600.0
    for k in range(24):
        lon, lat, st, *_ = step_particles(lon, lat, k / 24, f, None, dt, 0.0, rng)
    # northward displacement exact; eastward follows the analytical rhumb solution
    R = 6_371_008.8
    lat_exp = 20.0 + np.degrees(v * 86400 / R)
    phi0, phi1 = np.radians(20.0), np.radians(lat_exp)
    lon_exp = -50.0 + np.degrees(u / v * np.log(np.tan(np.pi / 4 + phi1 / 2) / np.tan(np.pi / 4 + phi0 / 2)))
    assert abs(lat[0] - lat_exp) < 1e-7  # float32 velocity storage (~1 cm)
    assert abs(lon[0] - lon_exp) < 2e-4


def test_diffusion_variance_2Kt():
    f = synthetic_field("zero")
    K, dt, n, steps = 50.0, 3600.0, 20000, 24
    rng = np.random.default_rng(1)
    lon = np.full(n, -60.0)
    lat = np.full(n, 25.0)
    for k in range(steps):
        lon, lat, *_ = step_particles(lon, lat, 0.0, f, None, dt, K, rng)
    R = 6_371_008.8
    dy = np.radians(lat - 25.0) * R
    dx = np.radians(lon + 60.0) * R * np.cos(np.radians(25.0))
    expected = 2 * K * dt * steps
    assert abs(dy.var() / expected - 1) < 0.05
    assert abs(dx.var() / expected - 1) < 0.05


def _run(cfg, sources, field, land=None):
    return run_transport(make_cohorts(sources), field, land, ocean_grid(), cfg)


def test_seed_reproducible_and_mass_conserved():
    f = synthetic_field("constant", 0.1, 0.05)
    cfg = TransportConfig(particles_per_cohort=6, horizon_days=20, dt_hours=6, diffusivity_m2s=20)
    s = [_src()]
    a, b = _run(cfg, s, f, land_mask()), _run(cfg, s, f, land_mask())
    assert np.array_equal(a.T_c, b.T_c) and np.array_equal(a.T_f, b.T_f)
    rep = mass_report(a, make_cohorts(s))
    assert rep["passes"] and rep["max_fraction_error"] < 1e-12
    assert rep["tensor_vs_floating_max_diff"] < 1e-6  # T stored as float32


def test_zero_emission_cohorts_introduce_no_mass():
    f = synthetic_field("zero")
    s = [_src(monthly=[0.0] * 12)]
    tr = _run(TransportConfig(particles_per_cohort=4, horizon_days=5, dt_hours=12), s, f)
    rep = mass_report(tr, make_cohorts(s))
    assert rep["total_released_tonnes"] == 0.0 and rep["final"]["floating"] == 0.0


def test_particles_cannot_cross_land():
    # a vertical land wall at -60..-59.5; strong eastward current pushes particles into it
    lm = land_mask()
    land = np.zeros_like(lm.land)
    i0 = int((-60 - lm.lon0) / lm.res)
    land[:, i0:i0 + 10] = True
    wall = LandMask(lm.lon0, lm.lat0, lm.res, land, "test wall")
    f = synthetic_field("constant", 1.5, 0.0)
    lon, lat = np.full(200, -62.0), np.linspace(10, 40, 200)
    rng = np.random.default_rng(0)
    st = np.full(200, FLOATING)
    for k in range(200):
        act = st == FLOATING
        nl, nt, s2, *_ = step_particles(lon[act], lat[act], 0.0, f, wall, 7200.0, 10.0, rng)
        lon[act], lat[act], st[act] = nl, nt, s2
    assert np.all(lon < -60.0)
    assert np.all(st == BEACHED)


def test_longitude_wrapping():
    assert np.allclose(wrap_lon(np.array([181.0, -181.0, 540.0])), [-179.0, 179.0, -180.0])
    assert abs(haversine_km(179.9, 0, -179.9, 0) - 22.24) < 0.1


def test_outside_domain_recorded_not_deleted():
    f = synthetic_field("constant", 0.0, 1.0)
    lon, lat = np.array([-50.0]), np.array([44.99])
    _, _, st, *_ = step_particles(lon, lat, 0.0, f, None, 3600.0, 0.0, np.random.default_rng(0), DOM)
    assert st[0] == OUTSIDE


def test_missing_velocity_documented_handling():
    f = synthetic_field("constant", 0.3, 0.0)
    u = f.u.copy()
    u[:, :, :] = np.nan
    fm = replace(f, u=u)
    uu, vv, miss = fm.sample(np.array([-50.0]), np.array([25.0]), 0.0)
    assert miss[0] and uu[0] == 0.0 and vv[0] == 0.0  # flagged, held (zero velocity), never dropped
    field = np.array([[1.0, np.nan, 3.0]])
    filled = inpaint(field, np.array([[True, True, True]]))
    assert np.isfinite(filled).all() and 1.0 <= filled[0, 1] <= 3.0


def test_tensor_totals_agree_with_accounting_and_timestep_stability():
    f = synthetic_field("constant", 0.2, 0.1)
    s = [_src(-45, 22)]
    cfg = TransportConfig(particles_per_cohort=40, horizon_days=30, dt_hours=4, diffusivity_m2s=10)
    a = _run(cfg, s, f, land_mask())
    b = _run(replace(cfg, dt_hours=2), s, f, land_mask())
    conv = tensor_convergence(a, b, ocean_grid(), 30)
    assert conv["mean_total_variation"] < 0.25
    assert mass_report(a, make_cohorts(s))["tensor_vs_floating_max_diff"] < 1e-6  # T stored as float32


def test_no_particle_present_before_release():
    f = synthetic_field("zero")
    s = [_src()]
    co = make_cohorts(s)
    tr = run_transport(co, f, None, ocean_grid(), TransportConfig(particles_per_cohort=8, horizon_days=10, dt_hours=12))
    first_day = co.month_start_day[tr.T_q]
    assert np.all(tr.T_t >= np.floor(first_day))
    assert np.all(tr.T_age >= 0)
