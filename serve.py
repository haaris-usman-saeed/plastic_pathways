"""Local server: static files + the Module 7 optimisation API (scipy HiGHS).

    .venv/bin/python serve.py            # http://127.0.0.1:5173

POST /api/optimize  {mode, budget, lam, annual_cap_share?, monthly_cap_share?, robust?}
POST /api/pareto    {budget}
GET  /api/health
Binds to 127.0.0.1 only. The physical transport/exposure matrices are loaded once from
data/processed/model.pkl; requests only re-solve the linear programme.
"""
from __future__ import annotations

import json
import pickle
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "backend"))

from pathways.optimize import (evaluate, largest_emitters_first, make_problem, mass_first_range,  # noqa: E402
                               pareto, proportional, solve)

MODEL = pickle.load(open(ROOT / "data" / "processed" / "model.pkl", "rb"))
P = make_problem(MODEL["E"], MODEL["L"], MODEL["receptors"], MODEL["cohorts"], MODEL["sources"], MODEL["ocfg"])
USE = MODEL["use"]
SCEN = [(np.nan_to_num(L[:, USE]), MODEL["E"] @ np.nan_to_num(L[:, USE])) for L in MODEL["L_scen"].values()]
SCEN_NAMES = list(MODEL["L_scen"].keys())


def _j(x):
    if isinstance(x, dict):
        return {k: _j(v) for k, v in x.items() if k != "y_tiers"}
    if isinstance(x, (list, tuple)):
        return [_j(v) for v in x]
    if isinstance(x, np.ndarray):
        return _j(x.tolist())
    if isinstance(x, (float, np.floating)):
        return float(x) if np.isfinite(x) else None
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def _caps(req):
    E = P.E
    kw = {}
    if req.get("annual_cap_share"):
        S = int(P.source_index.max()) + 1
        A = np.bincount(P.source_index, weights=E, minlength=S)
        kw["annual_cap"] = float(req["annual_cap_share"]) * A
    if req.get("monthly_cap_share"):
        kw["monthly_cap"] = np.full(12, float(req["monthly_cap_share"]) * E.sum())
    return kw


def optimize(req):
    t0 = time.perf_counter()
    mode = req.get("mode", "balanced")
    budget = float(req.get("budget", MODEL["default_budget"]))
    lam = float(req.get("lam", 0.5))
    kw = _caps(req)
    if mode in ("worst", "expected"):
        main = solve(P, mode, budget, lam, scenarios=SCEN, **kw)
    else:
        main = solve(P, mode, budget, lam, **kw)
    m, best, worst = mass_first_range(P, budget, lam, **kw)
    out = dict(plan=main, mass_first=m, mass_first_best=best, mass_first_worst=worst,
               largest_emitters=evaluate(P, largest_emitters_first(P, budget), lam),
               proportional=evaluate(P, proportional(P, budget), lam),
               receptor_ids=P.receptor_ids, groups=P.groups.tolist(), B=P.B,
               constraints=dict(budget=budget, **{k: True for k in kw}),
               scenario_names=SCEN_NAMES)
    if main.get("feasible"):
        y = main["y"]
        out["plan_under_scenarios"] = [dict(scenario=n, **{k: v for k, v in evaluate(P, y, lam, L=L, B=B).items()
                                                          if k in ("J_wildlife", "J_reef", "J_balanced")})
                                       for n, (L, B) in zip(SCEN_NAMES, SCEN)]
    out["elapsed_ms"] = (time.perf_counter() - t0) * 1000
    return _j(out)


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))

    def end_headers(self):
        if self.path.startswith("/data/bundle/") or self.path.endswith((".js", ".css", ".html", "/")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/health":
            return self._send(200, dict(ok=True, solver="scipy.optimize.linprog HiGHS", cohorts=len(P.E),
                                        receptors=len(P.B)))
        return super().do_GET()

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", 0))
            req = json.loads(self.rfile.read(n) or b"{}")
            if self.path == "/api/optimize":
                return self._send(200, optimize(req))
            if self.path == "/api/pareto":
                pts = pareto(P, float(req.get("budget", MODEL["default_budget"])), **_caps(req))
                return self._send(200, _j(pts))
            return self._send(404, dict(error="unknown endpoint"))
        except Exception as e:  # report, never pretend success
            return self._send(500, dict(error=str(e)))


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
    srv = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT)))
    print(f"Plastic Pathways on http://127.0.0.1:{port}  (optimiser: HiGHS via scipy)", flush=True)
    srv.serve_forever()
