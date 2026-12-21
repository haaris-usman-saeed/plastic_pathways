# Model card: Plastic Pathways (regional build 1.0.0)

**Evidence level:** hybrid demonstration. Real datasets drive every module; the assumptions that join them are listed below. It is a research model, not a forecast, and it reports overlap between plastic and habitat, not harm.

**Region:** 100°W–30°W, 5°N–45°N (western North Atlantic, Gulf of Mexico, Caribbean). Analysis grid 0.5°; land mask 1/20°; reef raster 1/100°.

## What it does

1. **Emissions (Module 1).** The 30 largest Atlantic-draining river outlets in the region from Meijer et al. 2021 (mid-point modelled estimates), at most 4 per country: 13,879 t/yr, 37.5% of the region's Atlantic-draining total of 37,033 t/yr. Each outlet is snapped to the nearest open-water cell with a fully wet 3×3 neighbourhood, up to 60 km away; the distance is flagged. Monthly mass uses a constant daily rate (λ = 0).
2. **Transport (Module 2).** 48 particles per source-month cohort (17,280 in total), released evenly through each month. RK2 midpoint advection in OSCAR 5-day currents, linear in time, plus Euler–Maruyama diffusion with K = 10 m²/s. The time step is 2 h and the horizon 180 days. Coasts are absorbing, tested at the step midpoint and end on the 1/20° land mask. Fate codes: afloat, beached, left the domain, removed. Results go into a sparse tensor T(cohort, day, cell) of mass fraction and mean age.
3. **Wildlife habitat use (Module 3).** OBIS Bonaire satellite telemetry, cleaned as follows:
   - duplicates removed;
   - speeds over 10 km/h removed;
   - fixes weighted by time to the next fix;
   - gaps longer than 72 h not credited.

   Each individual's positions are smoothed with a 50 km area-aware kernel. Each individual's monthly distribution is averaged across years, then individuals are weighted equally. Months without data stay unknown (NaN), never zero. Populations need at least 3 individuals.
4. **Reefs (Module 4).** UNEP-WCMC v4.1 polygons, rasterised at 1/100° as a union, with sub-pixel fragments added at their exact area. They are grouped into 11 Atlantic MEOW ecoregions (footprint receptors). A separate ocean-only 20 km proximity receptor exists for each region; it is reported but not used in the objective.
5. **Exposure (Module 5).** Wildlife: X = Σ T·H / A_eff. Reefs: X = Σ T·F / A_reef. Exposure per tonne emitted gives the matrix L (cohort × receptor). Critical windows (CCW) are runs of days above the 90th percentile of known days on the recurring calendar.
6. **Attribution (Module 6).** Shares by source, source × month, country and geography. Counterfactuals are exact because exposure is linear in emissions.
7. **Optimisation (Module 7).** A linear programme in scipy HiGHS:
   - **Decision variable:** prevented mass y per cohort, in two convex cost tiers (30% of the cohort at 1 unit/t, a further 30% at 2.5 units/t), capped at 60% of the cohort.
   - **Objectives:** mass, turtles, reefs, balanced λ, max–min over the two groups, robust worst-case and expected over 7 scenarios.
   - **Constraints:** budget, plus optional per-source annual caps, monthly capacity, country budgets and minimum group benefit.
   - **Group objectives:** equal-weight means of percentage reduction over receptors with positive baseline exposure.
   - **Benchmarks:** exact mass-first, with the best and worst ecological outcome among mass-optimal plans; largest-emitters-first heuristic; uniform proportional; Pareto front from a weighted sweep plus ε-constraint.
8. **Uncertainty and validation (Module 8).**
   - time-step convergence;
   - seed variation;
   - scenarios: K = 1 and K = 100; annual-mean currents; second seed; turtle timing ±14 days; non-seasonal habitat;
   - fixed-plan scenario benchmark and decision stability;
   - ablations A, B, D, E and F;
   - bootstrap over individuals.

## Key results (reference run, 48 particles per cohort)

| Quantity | Value |
|---|---|
| Beached within 180 days | 94.6% (K = 1: 92.3%, K = 100: 96.9%, annual-mean currents: 92.2%) |
| Mean days afloat per tonne | 30.9 (dt 1 h: 30.7) |
| Mass balance error | 1.1 × 10⁻¹⁶ (fraction) |
| Particle time in in-painted velocity | 41% |
| Receptors with non-zero exposure | 22 of 25 (Northern Gulf of Mexico reefs and proximity, and Guianan proximity have none) |
| Balanced plan at 2,190 units (15% of maximum cost) | turtles −54%, reefs −44%, 1,430 t prevented |
| Mass-first at the same budget | turtles −21%, reefs −27%, 2,190 t prevented; mass-optimal plans span 0%–30% mean reduction |
| Largest emitters first | turtles −11%, reefs −6% |
| Balanced vs mass-first across 7 scenarios | balanced ahead in 7/7, by 11–25 percentage points |

All figures are reductions in a modelled exposure index relative to no action. They are not counts of animals, mortality, ingestion or reef condition.

## Deviations from the specification

| Spec item | What was done | Why |
|---|---|---|
| Hydrology-weighted monthly emissions (GloFAS) | Constant daily rate, λ = 0; a labelled HYPOTHETICAL seasonal profile is run only as a sensitivity test | GloFAS needs a Copernicus account and API key |
| Full inventory of sources | 30 largest outlets, at most 4 per country (37.5% of the region's riverine total) | Keeps the transport tensor small enough for an interactive bundle |
| Multi-year currents | 2012 OSCAR cycle recycled (period 366 d) for carry-over into the next year | 2013 on the ERDDAP server has only 15 snapshots |
| Windage and Stokes drift | Not included | Not in the acquired data; flagged as a limitation |
| Mansfield turtle tracks (Dryad) | Not used; OBIS Bonaire telemetry used instead. The loader accepts Mansfield files if placed manually | Dryad returned 401/403 |
| Life stage | "not reported" (absent from the source) | Data gap |
| Drifter validation | Not evaluated | NOAA GDP ERDDAP returned empty 302/400 responses |
| Plastic-observation validation | Not evaluated | No compatible floating-macroplastic observations acquired |
| Held-out wildlife validation | Not evaluated; bootstrap over individuals reported instead | 3–13 individuals per population |
| Ablation C (constant vs seasonal emissions) | Not applicable | Reference already uses constant emissions |
| Protected status of reefs | Not evaluated | WDPA not ingested |
| Costs and preventable fraction | Two hypothetical tiers and a 60% ceiling | No cost data; placeholders for comparing plans only |

## Limitations

- One current year; no inter-annual variability.
- Beaching is permanent; no resuspension, sinking, fragmentation or windage.
- 62.5% of the region's modelled riverine input and all coastal and at-sea sources are missing.
- The turtle populations come from one tagging site and few animals. They are not representative of their species in the region.
- OSCAR gaps were in-painted: 41% of particle time is in filled velocity.
- The 0.5° analysis grid blurs nearshore structure. Proximity receptors exist to show how sensitive the results are to that blurring.

## Intended use

Exploring how currents and timing connect river sources to habitats, and comparing intervention strategies under stated assumptions. It is not suitable for operational forecasting or site-level decisions, and it does not support any claim about animals protected or harm avoided.
