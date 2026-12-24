"""Demo issuers and their bonds.

The company names are real; the bonds are NOT. Coupons, maturities and sizes are made up to look plausible, and every
price built on them is simulated. IDs are Pillar's own (not CUSIPs).
"""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd


@dataclass(frozen=True)
class Issuer:
    ticker: str
    name: str
    group: str
    rating: str
    spread_bp: float    # long-run 5-year spread
    vol: float          # daily volatility of log spread
    slope_bp: float     # extra spread per unit of ln(maturity / 5)
    trades_per_day: float


ISSUERS = [
    Issuer("AAPL", "Apple", "Mega-cap", "AA+", 45, 0.022, 14, 5.0),
    Issuer("ORCL", "Oracle", "AI infrastructure", "BBB", 135, 0.027, 32, 4.0),
    Issuer("CRWV", "CoreWeave", "AI infrastructure", "B+", 480, 0.030, 40, 6.0),
]
BY_TICKER = {i.ticker: i for i in ISSUERS}

# ticker, coupon %, maturity, issued, size ($ millions)
_BONDS = [
    ("AAPL", 3.250, "2028-02-15", "2018-02-15", 2500), ("AAPL", 4.100, "2030-05-10", "2023-05-10", 2000),
    ("AAPL", 4.300, "2033-05-10", "2023-05-10", 1500), ("AAPL", 4.650, "2036-08-15", "2025-08-15", 1750),
    ("AAPL", 3.850, "2043-05-04", "2013-05-04", 3000), ("AAPL", 4.850, "2053-05-10", "2023-05-10", 1250),
    ("ORCL", 2.800, "2027-04-01", "2020-04-01", 2250), ("ORCL", 4.500, "2029-07-15", "2024-07-15", 1500),
    ("ORCL", 4.900, "2032-02-06", "2025-02-06", 1750), ("ORCL", 5.350, "2035-08-03", "2025-08-03", 3000),
    ("ORCL", 5.550, "2045-02-06", "2025-02-06", 1500), ("ORCL", 5.950, "2055-09-26", "2025-09-26", 3500),
    ("CRWV", 9.250, "2030-06-01", "2024-05-21", 2000), ("CRWV", 9.000, "2031-02-01", "2025-07-25", 1750),
    ("CRWV", 8.750, "2032-10-15", "2026-04-15", 1250),
]


def bonds() -> pd.DataFrame:
    rows = []
    for k, (t, cpn, mat, issued, mm) in enumerate(_BONDS):
        rows.append({"bond": f"{t}-{mat[:4]}", "ticker": t, "issue_id": k, "coupon": cpn / 100, "freq": 2,
                     "maturity": pd.Timestamp(mat), "offering_date": pd.Timestamp(issued), "offering_amt": mm * 1000.0,
                     "rule_144a": "N"})
    b = pd.DataFrame(rows)
    assert b["bond"].is_unique
    return b
