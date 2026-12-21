"""Modules 5-8: exposure, attribution, optimisation and integrity tests on analytic fixtures."""
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pytest

from pathways.attribution import counterfactual, ecological_shares, country_matrix
from pathways.exposure import _runs, compute_exposure
from pathways.grid import ocean_grid
from pathways.optimize import Problem, evaluate, group_weights, mass_first_range, solve, pareto

G = ocean_grid()


# ---------- a tiny analytic transport result: one cohort sits in a known cell for n days ----------
def fake_tr(days_in_cell, cell, n_days=30, frac=1.0, Q=1):
    T_q, T_t, T_c, T_f, T_age = [], [], [], [], []
    for q in range(Q):
        for d in range(days_in_cell):
            T_q.append(q); T_t.append(d); T_c.append(cell); T_f.append(frac); T_age.append(d + 0.5)
    fate = np.zeros((Q, n_days, 5))
    return SimpleNamespace(T_q=np.array(T_q, np.int32), T_t=np.array(T_t, np.int16), T_c=np.array(T_c, np.int32),
                           T_f=np.array(T_f, np.float32), T_age=np.array(T_age, np.float32), fate=fate,
                           n_days=n_days, cfg=SimpleNamespace(horizon_days=30), n_per_cohort=1,
                           p_cells=np.full((Q, 31), -1, np.int32), p_cohort=np.arange(Q), p_release=np.zeros(Q))


def fake_pop(H_month_value, cell, known=True):
    H = np.zeros((12, G.n_cells))
    H[:, cell] = H_month_value
    if not known:
        H[:] = np.nan
    return SimpleNamespace(receptor_id="W_T", species="Testudo", population_id="P", eligible=True,
                           n_individuals=5, n_individuals_month=np.full(12, 5), flags=[], source_dataset="synthetic")


def fake_reef(cell, F, area):
    return SimpleNamespace(receptor_id="R_T", receptor_name="reef", kind="footprint", region="x",
                           area_km2=area, n_polygons=1, flags=[], cells=np.array([cell]), F_cells=np.array([F]))


CELL = int(G.cell_index(-60.25, 20.25))


def _pop(v, known=True):
    p = fake_pop(v, CELL, known)
    H = np.zeros((12, G.n_cells)); H[:, CELL] = v
    if not known:
        H[:] = np.nan
    p.H = H
    return p


def test_reef_one_tonne_ten_days_is_ten_tonne_days():
    tr = fake_tr(10, CELL)
    em = compute_exposure(tr, G, [], [fake_reef(CELL, 1.0, 2.0)])
    assert np.isclose(em.mass_overlap[0, 0].sum() * 1.0, 10.0)        # tonne-days per tonne
    assert np.isclose(em.L[0, 0], 10.0 / 2.0)                          # area-normalised


def test_zero_mass_zero_overlap_and_residence_time_increases_exposure():
    a = compute_exposure(fake_tr(5, CELL), G, [_pop(0.3)], [fake_reef(CELL, 0.5, 1.0)])
    b = compute_exposure(fake_tr(15, CELL), G, [_pop(0.3)], [fake_reef(CELL, 0.5, 1.0)])
    assert np.all(b.L > a.L)
    E0 = np.zeros(1)
    assert np.all(E0 @ a.L == 0)


def test_zero_habitat_zero_overlap_unknown_stays_unknown():
    em0 = compute_exposure(fake_tr(5, CELL), G, [_pop(0.0)], [])
    assert em0.L[0, 0] == 0.0
    emu = compute_exposure(fake_tr(5, CELL), G, [_pop(0.3, known=False)], [])
    assert np.isnan(emu.X[0, 0, :]).all() and emu.coverage[0, 0] == 0.0


def test_doubling_emissions_doubles_exposure_and_matrix_matches_direct():
    em = compute_exposure(fake_tr(7, CELL), G, [_pop(0.2)], [fake_reef(CELL, 0.4, 3.0)])
    E = np.array([5.0])
    R1, R2 = (E @ em.L), (2 * E @ em.L)
    assert np.allclose(R2, 2 * R1)
    A = max(G.ocean_area_km2.ravel()[CELL], 0.05 * G.area_km2.ravel()[CELL])
    direct_w = 5.0 * 7 * 1.0 * 0.2 / A
    direct_r = 5.0 * 7 * 1.0 * 0.4 / 3.0
    assert np.isclose(R1[0], direct_w) and np.isclose(R1[1], direct_r)


def test_ccw_runs_merge_cyclically():
    m = np.zeros(10, bool); m[[0, 1, 8, 9, 4]] = True
    assert sorted(_runs(m)) == [(4, 4), (8, 1)]


# ---------- attribution ----------
def test_shares_sum_to_one_and_zero_sources_contribute_zero():
    L = np.array([[0.0004], [0.004], [0.0015]])
    E = np.array([500.0, 100.0, 200.0])
    Rabs, A = ecological_shares(E, L)
    assert np.isclose(A.sum(), 1.0)
    assert np.allclose(A[:, 0], [0.2222, 0.4444, 0.3333], atol=1e-3)  # spec worked example
    _, A0 = ecological_shares(np.array([0.0, 100.0, 200.0]), L)
    assert A0[0, 0] == 0.0
    _, Anone = ecological_shares(np.zeros(3), L)
    assert np.isnan(Anone).all()  # no modelled exposure -> undefined, not 0


def test_counterfactual_matches_direct_and_never_increases():
    rng = np.random.default_rng(0)
    E, L = rng.random(6) * 100, rng.random((6, 3))
    x = rng.random(6)
    base, rev, red = counterfactual(E, L, x)
    assert np.allclose(rev, (E * (1 - x)) @ L) and np.all(red >= 0)
    _, rev_all, _ = counterfactual(E, L, np.ones(6))
    assert np.allclose(rev_all, 0)
    # spec example: preventing 50% of source A removes 22.2% * 0.5 of reef exposure
    _, _, r = counterfactual(np.array([500., 100., 200.]), np.array([[.0004], [.004], [.0015]]), [0.5, 0, 0])
    assert np.isclose(r[0] / 0.9, 0.111, atol=1e-3)


def test_country_aggregation_preserves_total():
    co = SimpleNamespace(source_index=np.array([0, 0, 1, 2]))
    srcs = [SimpleNamespace(country="A"), SimpleNamespace(country="B"), SimpleNamespace(country="A")]
    E = np.array([1.0, 2.0, 3.0, 4.0]); L = np.array([[1.0], [2.0], [0.5], [0.25]])
    names, Gm, Gn = country_matrix(E, L, co, srcs)
    assert np.isclose(Gm.sum(), E @ L[:, 0]) and np.isclose(Gn.sum(), 1)


# ---------- optimisation (spec Module 7 worked example) ----------
def spec_problem():
    # three cohorts, 100 t each; max preventable 80/50/40 t; costs 1/2/1.5 per t;
    # benefits per tonne: wildlife .1%/.7%/.2%, reef .1%/.1%/.8%
    E = np.array([100.0, 100.0, 100.0])
    Bw, Br = 1.0, 1.0
    L = np.array([[0.001, 0.001], [0.007, 0.001], [0.002, 0.008]])
    P = Problem(E, L, np.array(["wildlife", "reef"]), ["W", "R"], np.arange(3), np.array([1, 1, 1]),
                np.zeros(3, int), [(1.0, 1.0)], 1.0, np.array([Bw, Br]), np.array([True, True]))
    return P


def _solve_spec(mode, budget=80, lam=0.5):
    P = spec_problem()
    caps = np.array([80.0, 50.0, 40.0])
    costs = np.array([1.0, 2.0, 1.5])
    # encode per-cohort caps and costs exactly: one tier per cohort via E scaling
    P2 = replace(P, E=caps, L=P.L, alpha=1.0, tiers=[(1.0, 1.0)])
    # cost differs per cohort -> scale variables: y' = cost*y
    Ls = P.L / costs[:, None]
    P3 = replace(P2, E=caps * costs, L=Ls)
    r = solve(P3, mode, budget, lam)
    r["y_tonnes"] = r["y"] / costs
    return r


def test_spec_example_wildlife_reef_mass():
    w = _solve_spec("wildlife")
    assert np.allclose(w["y_tonnes"], [0, 40, 0], atol=1e-6)        # 40 t, 28% wildlife
    assert np.isclose(w["J_wildlife"], 0.28)
    r = _solve_spec("reef")
    assert np.allclose(r["y_tonnes"], [20, 0, 40], atol=1e-6)       # 60 t, 34% reef
    assert np.isclose(r["J_reef"], 0.34)
    m = _solve_spec("mass")
    assert np.isclose(m["y_tonnes"].sum(), 80)                       # mass-first prevents 80 t


def test_budget_monotone_constraints_respected_and_zero_budget():
    P = spec_problem()
    prev = -1
    for b in [0, 10, 40, 80, 200]:
        r = solve(P, "balanced", b)
        assert r["feasible"]
        assert r["resource_used"] <= b + 1e-6
        assert np.all(r["y"] <= P.alpha * P.E + 1e-9) and np.all(P.E - r["y"] >= -1e-9)
        assert r["objective_value"] >= prev - 1e-12
        prev = r["objective_value"]
        if b == 0:
            assert r["prevented_tonnes"] == 0


def test_objective_optimality_against_alternatives():
    P = spec_problem()
    w, rf, m = solve(P, "wildlife", 80), solve(P, "reef", 80), solve(P, "mass", 80)
    for other in (rf, m, solve(P, "balanced", 80)):
        assert w["J_wildlife"] >= other["J_wildlife"] - 1e-9
        assert rf["J_reef"] >= other["J_reef"] - 1e-9
        assert m["prevented_tonnes"] >= other["prevented_tonnes"] - 1e-9
    # weights change decisions, not the physical L
    L0 = P.L.copy()
    solve(P, "balanced", 80, lam=0.9)
    assert np.array_equal(L0, P.L)


def test_infeasible_target_reported():
    r = solve(spec_problem(), "reef", 10, min_group={"wildlife": 0.99})
    assert not r["feasible"] and r["feasibility_status"] == "infeasible"


def test_unknown_receptor_excluded_not_zero():
    P = spec_problem()
    P = replace(P, B=np.array([1.0, 0.0]), evaluable=np.array([True, False]))
    ev = evaluate(P, np.array([10.0, 0, 0]))
    assert ev["excluded_receptors"] == ["R"] and np.isnan(ev["receptor_reduction"][1])
    assert np.isclose(group_weights(P).sum(), 1.0)


def test_mass_first_range_and_pareto_nondominated():
    P = spec_problem()
    m, best, worst = mass_first_range(P, 80)
    assert best["prevented_tonnes"] >= m["prevented_tonnes"] - 1e-6
    assert best["J_balanced"] >= worst["J_balanced"] - 1e-12
    front = pareto(P, 80)
    for a in front:
        for b in front:
            assert not (b["J_wildlife"] > a["J_wildlife"] + 1e-9 and b["J_reef"] > a["J_reef"] + 1e-9)


def test_maxmin_balances_groups():
    r = solve(spec_problem(), "maxmin", 80)
    assert r["feasible"] and abs(r["J_wildlife"] - r["J_reef"]) < 1e-6 or min(r["J_wildlife"], r["J_reef"]) > 0
