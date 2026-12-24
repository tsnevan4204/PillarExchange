"""Credit-default-swap math for the synthetic CDS / CDX-style feeds.

There is no public CDS data (CDX and single-name CDS trade OTC between ISDA counterparties), so the
CDS feeds are built from the bond market instead: the 5-year credit spread of a basket of bonds is
the market's price of 5-year default risk on those issuers, up to a basis.

This module turns a 5-year par credit spread into what a CDS trader quotes:

  * a flat **hazard rate** (default intensity), solved exactly from the par-spread equation,
  * the **5-year default probability** implied by that hazard rate,
  * the **risky annuity** (RPV01: PV of 1bp a year of premium paid quarterly until default or maturity),
  * a **CDX-convention price**: index CDS trade with a fixed coupon (100bp IG, 500bp HY) plus an upfront,
    and the quoted price is 100 - upfront. A long position in the price is a protection seller
    (long credit risk), exactly like being long a bond.

The pricing is the standard flat-hazard reduced-form model (the same structure as the ISDA standard
model, minus its day-count and step-in details). All rates are decimals and continuous-compounding
for discounting; spreads in the public functions are in basis points.
"""
from __future__ import annotations

import numpy as np

# Market conventions for the standard North American index CDS contracts.
CDX_CONVENTIONS = {
    "IG": {"coupon_bp": 100.0, "recovery": 0.40},
    "HY": {"coupon_bp": 500.0, "recovery": 0.30},
}
PAYMENTS_PER_YEAR = 4      # premium paid quarterly
TENOR_YEARS = 5.0


def _legs(hazard, rate, tenor=TENOR_YEARS, freq=PAYMENTS_PER_YEAR):
    """(premium RPV01 per unit spread, protection-leg PV per unit loss) for flat hazard and rate."""
    hazard = np.asarray(hazard, dtype=float)[..., None]
    rate = np.asarray(rate, dtype=float)[..., None]
    n = int(round(tenor * freq))
    t = np.arange(1, n + 1) / freq
    dt = 1.0 / freq
    df = np.exp(-rate * t)
    q = np.exp(-hazard * t)
    q_prev = np.exp(-hazard * (t - dt))
    # premium: full coupon if alive at payment date, plus half a period accrued if default happens in it
    rpv01 = (dt * df * q + 0.5 * dt * df * (q_prev - q)).sum(-1)
    # protection: pays (1-R) at default; integral of lambda * exp(-(r+lambda)u) du, closed form
    k = (rate + hazard)[..., 0]
    h = hazard[..., 0]
    with np.errstate(divide="ignore", invalid="ignore"):
        prot = np.where(k > 1e-12, h / k * (1 - np.exp(-k * tenor)), h * tenor)
    return rpv01, prot


def par_spread_bp(hazard, recovery, rate, tenor=TENOR_YEARS):
    rpv01, prot = _legs(hazard, rate, tenor)
    return (1 - np.asarray(recovery)) * prot / rpv01 * 1e4


def hazard_from_spread(spread_bp, recovery, rate, tenor=TENOR_YEARS, iters=60):
    """Flat hazard rate that reprices a par CDS at `spread_bp`; vectorized bisection."""
    s = np.asarray(spread_bp, dtype=float)
    rec = np.broadcast_to(np.asarray(recovery, dtype=float), s.shape)
    r = np.broadcast_to(np.asarray(rate, dtype=float), s.shape)
    lo = np.zeros_like(s)
    hi = np.full_like(s, 5.0)               # 500%/yr: far past any traded name
    for _ in range(iters):
        mid = 0.5 * (lo + hi)
        too_low = par_spread_bp(mid, rec, r, tenor) < s
        lo = np.where(too_low, mid, lo)
        hi = np.where(too_low, hi, mid)
    out = 0.5 * (lo + hi)
    return np.where(np.isfinite(s) & (s >= 0), out, np.nan)


def rpv01(hazard, rate, tenor=TENOR_YEARS):
    return _legs(hazard, rate, tenor)[0]


def default_probability(hazard, horizon=TENOR_YEARS):
    return 1.0 - np.exp(-np.asarray(hazard, dtype=float) * horizon)


def cdx_quote(spread_bp, rate, family: str, tenor=TENOR_YEARS, recovery: float | None = None) -> dict:
    """Everything a CDS feed publishes for a 5y par spread, using the CDX conventions of `family`."""
    conv = CDX_CONVENTIONS[family]
    rec = conv["recovery"] if recovery is None else recovery
    s = np.asarray(spread_bp, dtype=float)
    lam = hazard_from_spread(s, rec, rate, tenor)
    a = rpv01(lam, rate, tenor)
    upfront = (s - conv["coupon_bp"]) / 1e4 * a * 100.0        # % of notional the protection buyer pays
    return {"spread_bp": s, "hazard": lam, "default_prob_5y": default_probability(lam, tenor),
            "rpv01": a, "upfront_pct": upfront, "price": 100.0 - upfront,
            "coupon_bp": conv["coupon_bp"], "recovery": rec}
