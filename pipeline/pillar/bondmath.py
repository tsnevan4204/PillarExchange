"""Vectorized fixed-coupon bond math (street convention, 30/360, semiannual).

All functions take numpy arrays so millions of trades can be priced at once.
Yields are decimal (0.05 = 5%), prices are % of par (clean unless stated).
"""
from __future__ import annotations

import numpy as np
import pandas as pd


def days_30_360(start: pd.Series | pd.DatetimeIndex, end: pd.Series | pd.DatetimeIndex) -> np.ndarray:
    """30/360 US (bond basis) day count between two date arrays."""
    s = pd.DatetimeIndex(start)
    e = pd.DatetimeIndex(end)
    d1 = np.minimum(s.day.to_numpy(), 30)
    d2 = e.day.to_numpy().copy()
    d2 = np.where((d2 == 31) & (d1 >= 30), 30, d2)
    return (360 * (e.year.to_numpy() - s.year.to_numpy())
            + 30 * (e.month.to_numpy() - s.month.to_numpy())
            + (d2 - d1)).astype(float)


def period_structure(settle, maturity, freq: int = 2):
    """Return (n, w): coupons remaining and fraction of a period until the next coupon.

    Periods are measured in 30/360 units of 360/freq days, which reproduces the
    usual coupon schedule rolled back from maturity.
    """
    p = days_30_360(settle, maturity) / (360.0 / freq)
    p = np.maximum(p, 1e-9)
    n = np.ceil(p)
    w = p - (n - 1)  # in (0, 1]
    return n, w


def dirty_price_from_yield(y, coupon, n, w, freq: int = 2):
    """Dirty price (% of par) for yield y, annual coupon rate (decimal)."""
    y = np.asarray(y, dtype=float)
    c = np.asarray(coupon, dtype=float) * 100.0 / freq
    v = 1.0 / (1.0 + y / freq)
    # sum_{k=0}^{n-1} v^(k+w) = v^w (1 - v^n) / (1 - v); guard y ~ 0
    with np.errstate(divide="ignore", invalid="ignore"):
        annuity = np.where(np.abs(1 - v) > 1e-12, v ** w * (1 - v ** n) / (1 - v), n * v ** w)
    return c * annuity + 100.0 * v ** (n - 1 + w)


def accrued_interest(coupon, w, freq: int = 2):
    return np.asarray(coupon, dtype=float) * 100.0 / freq * (1.0 - np.asarray(w, dtype=float))


def ytm_from_clean_price(clean, coupon, settle, maturity, freq: int = 2,
                         lo: float = -0.2, hi: float = 2.0, iters: int = 80) -> np.ndarray:
    """Yield to maturity by vectorized bisection (robust for any price > 0).

    Returns NaN where inputs are invalid or the bond has matured.
    """
    clean = np.asarray(clean, dtype=float)
    coupon = np.asarray(coupon, dtype=float)
    n, w = period_structure(settle, maturity, freq)
    dirty = clean + accrued_interest(coupon, w, freq)
    a = np.full(clean.shape, lo)
    b = np.full(clean.shape, hi)
    for _ in range(iters):
        m = 0.5 * (a + b)
        too_high_price = dirty_price_from_yield(m, coupon, n, w, freq) > dirty
        a = np.where(too_high_price, m, a)   # price too high -> need higher yield
        b = np.where(too_high_price, b, m)
    y = 0.5 * (a + b)
    bad = (~np.isfinite(clean)) | (clean <= 0) | (~np.isfinite(coupon)) | \
          (days_30_360(settle, maturity) <= 0) | (y <= lo + 1e-6) | (y >= hi - 1e-6)
    return np.where(bad, np.nan, y)


def modified_duration(y, coupon, settle, maturity, freq: int = 2, bump: float = 1e-4):
    """Modified duration (years) via central difference on the dirty price."""
    n, w = period_structure(settle, maturity, freq)
    p0 = dirty_price_from_yield(y, coupon, n, w, freq)
    up = dirty_price_from_yield(np.asarray(y) + bump, coupon, n, w, freq)
    dn = dirty_price_from_yield(np.asarray(y) - bump, coupon, n, w, freq)
    return (dn - up) / (2 * bump * p0)
