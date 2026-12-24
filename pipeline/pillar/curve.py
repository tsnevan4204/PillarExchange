"""US Treasury constant-maturity curve (Federal Reserve H.15 via FRED, public domain)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

SERIES = {"DGS1MO": 1 / 12, "DGS3MO": 0.25, "DGS6MO": 0.5, "DGS1": 1, "DGS2": 2, "DGS3": 3,
          "DGS5": 5, "DGS7": 7, "DGS10": 10, "DGS20": 20, "DGS30": 30}
FILE = Path(__file__).resolve().parents[1] / "data" / "treasury_curve.csv"


def load(path: Path = FILE) -> pd.DataFrame:
    """Rows: dates. Columns: tenor in years. Values: decimals."""
    c = pd.read_csv(path, index_col="date", parse_dates=True).rename(columns=SERIES) / 100.0
    c.index = c.index.astype("datetime64[ns]")
    return c


def interp_curve(curve: pd.DataFrame, dates: pd.Series, tenors: np.ndarray) -> np.ndarray:
    """Linear interpolation of the Treasury curve at (date, tenor) pairs, flat beyond the ends."""
    curve = curve.sort_index()
    t = np.asarray(curve.columns, dtype=float)
    order = np.argsort(t)
    t = t[order]
    vals = curve.to_numpy()[:, order]
    # as-of date match (previous available curve) so weekends/holidays work
    idx = curve.index.searchsorted(pd.DatetimeIndex(dates), side="right") - 1
    idx = np.clip(idx, 0, len(curve) - 1)
    rows = vals[idx]
    tenors = np.clip(np.asarray(tenors, dtype=float), t[0], t[-1])
    j = np.clip(np.searchsorted(t, tenors, side="right") - 1, 0, len(t) - 2)
    t0, t1 = t[j], t[j + 1]
    y0 = rows[np.arange(len(rows)), j]
    y1 = rows[np.arange(len(rows)), j + 1]
    return y0 + (y1 - y0) * (tenors - t0) / (t1 - t0)
