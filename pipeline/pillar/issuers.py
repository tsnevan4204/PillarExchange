"""Issuer bond index and single-name CDS feed: Pillar methodology v1.

The functions here are the team's research pipeline (private `bonds` repo), unchanged in method. What was left out is
everything tied to licensed data: the WRDS/BigQuery pulls, FISD identifiers, CUSIPs and real price history.

Issuer bond index
  - eligible: fixed-coupon senior bonds, at least MIN_YEARS_LEFT to maturity and MIN_AMOUNT_K outstanding, issued
    before the rebalance, marked in the last REBAL_MAX_AGE_DAYS days
  - weights: market value (amount x full price) at the prior month end, reset monthly
  - total return: coupons are held as cash until month end, then reinvested. Base 100.

CDS feed: the issuer's 5-year spread, read off a line in log-maturity through its bonds' spreads.

A bond that didn't trade today is priced at its last mark's spread plus the issuer's own spread move since then.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import bondmath, cds
from .curve import interp_curve

METHOD_VERSION = "pillar-issuer-1.0"
MIN_YEARS_LEFT = 1.0          # roll out of a bond a year before it matures
MIN_AMOUNT_K = 250_000        # $250M outstanding (amounts are in $ thousands)
REBAL_MAX_AGE_DAYS = 31       # must have traded in the month before joining
PRICE_MAX_AGE_DAYS = 60       # stop pricing a bond whose last mark is older than this
CDS_TENOR = 5.0
CDS_MATURITY_RANGE = (1.0, 15.0)
CDS_MIN_SPREAD_BP = 1.0       # protection can't cost less than nothing
CDS_RECOVERY = 0.40           # standard for senior unsecured single-name CDS
PERP_COUPON_BP = 100.0        # reference coupon of the perp mark. Fixed for the life of a market: see protection_mark


def settle_dates(d: pd.Series) -> pd.DatetimeIndex:
    lag = np.where(d >= "2024-05-28", 1, 2)
    return pd.DatetimeIndex(np.busday_offset(d.to_numpy().astype("datetime64[D]"), lag, roll="forward"))


def _fixed_effects(obs: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
    """Fit s_it = alpha_i + delta_t by least squares (repeat-sales / Case-Shiller-style index).

    Only bonds that actually traded on day t inform delta_t, so a stale bond never mutes the index,
    and alpha_i absorbs each bond's own level so composition changes don't cause jumps.
    """
    from scipy.sparse import csr_matrix
    from scipy.sparse.linalg import lsqr
    b = obs["bond_id"].astype("category")
    d = obs["t"].astype("category")
    nb, nd = len(b.cat.categories), len(d.cat.categories)
    bi, di = b.cat.codes.to_numpy().astype(np.int64), d.cat.codes.to_numpy().astype(np.int64)
    r = np.arange(len(obs))
    k = di > 0  # day 0 is the base (delta = 0)
    A = csr_matrix((np.ones(len(obs) + k.sum()), (np.r_[r, r[k]], np.r_[bi, nb + di[k] - 1])),
                   shape=(len(obs), nb + nd - 1))
    sol = lsqr(A, obs["s"].to_numpy(), atol=1e-12, btol=1e-12, iter_lim=20000)[0]
    return pd.Series(sol[:nb], index=b.cat.categories), pd.Series(np.r_[0.0, sol[nb:]], index=d.cat.categories)


def spread_factor(marks: pd.DataFrame, calendar: pd.DatetimeIndex) -> pd.Series:
    """Issuer spread level by day (bp; only its changes are used). Fixed effects s_it = a_i + d_t fitted month by
    month on the issuer's own marks, chain-linked through each month's last traded day; days without trades
    carry the last level."""
    m = marks[["bond_id", "trd_exctn_dt", "g_spread_bp"]].rename(columns={"trd_exctn_dt": "t", "g_spread_bp": "s"})
    m = m.assign(per=m["t"].dt.to_period("M"))
    level = pd.Series(dtype=float, index=pd.DatetimeIndex([]))
    prev_last = None
    for per in sorted(m["per"].unique()):
        obs = m[(m["per"] == per) | (m["t"] == prev_last)]
        if obs["t"].nunique() < 2:
            if obs["t"].nunique() == 1 and prev_last is None:      # very first month with a single day
                level = pd.Series([0.0], index=[obs["t"].iloc[0]])
                prev_last = obs["t"].iloc[0]
            continue
        _, delta = _fixed_effects(obs[["bond_id", "t", "s"]])
        delta.index = pd.DatetimeIndex(delta.index)
        if prev_last is not None and prev_last in delta.index and prev_last in level.index:
            delta = delta - delta[prev_last] + level[prev_last]
        new = delta[delta.index.to_period("M") == per]
        level = pd.concat([level[level.index < new.index.min()], new])
        prev_last = new.index.max()
    return level.reindex(calendar).ffill()


def bond_values(marks: pd.DataFrame, factor: pd.Series, ref: pd.DataFrame, curve: pd.DataFrame,
                calendar: pd.DatetimeIndex) -> pd.DataFrame:
    """Every bond of one issuer on every market day it can be priced: spread, yield, clean/dirty price, accrued,
    coupons remaining, duration. Bonds that traded today use today's mark."""
    mk = marks[["bond_id", "trd_exctn_dt", "g_spread_bp", "n"]].rename(
        columns={"trd_exctn_dt": "mark_dt", "g_spread_bp": "mark_spread_bp", "n": "prints"}).sort_values("mark_dt")
    g = pd.DataFrame({"bond_id": mk["bond_id"].unique()}).merge(pd.DataFrame({"date": calendar}), how="cross")
    g = g.sort_values("date")
    g = pd.merge_asof(g, mk, left_on="date", right_on="mark_dt", by="bond_id", direction="backward")
    g = g.dropna(subset=["mark_dt"])
    g["age_days"] = (g["date"] - g["mark_dt"]).dt.days
    g = g[g["age_days"] <= PRICE_MAX_AGE_DAYS]
    g["traded_today"] = g["age_days"] == 0
    g["prints"] = np.where(g["traded_today"], g["prints"], 0)
    f = factor.astype(float)
    g["spread_bp"] = g["mark_spread_bp"] + (f.reindex(g["date"]).to_numpy() - f.reindex(g["mark_dt"]).to_numpy())
    g = g.merge(ref[["bond", "coupon", "maturity", "freq", "issue_id", "offering_amt"]].rename(
        columns={"bond": "bond_id"}), on="bond_id")
    g = g[g["maturity"] > g["date"]].reset_index(drop=True)
    g["years_to_mat"] = (g["maturity"] - g["date"]).dt.days / 365.25
    g["tsy"] = interp_curve(curve, g["date"], g["years_to_mat"].to_numpy())
    g["yield"] = g["tsy"] + g["spread_bp"] / 1e4
    settle = settle_dates(g["date"])
    for col in ("dirty", "accrued", "n_cpn", "mod_dur"):
        g[col] = np.nan
    for fq, part in g.groupby("freq"):
        ix = part.index.to_numpy()
        n, w = bondmath.period_structure(settle[ix], part["maturity"], int(fq))
        cpn = part["coupon"].to_numpy(float)
        y = part["yield"].to_numpy()
        g.loc[ix, "dirty"] = bondmath.dirty_price_from_yield(y, cpn, n, w, int(fq))
        g.loc[ix, "accrued"] = bondmath.accrued_interest(cpn, w, int(fq))
        g.loc[ix, "n_cpn"] = n
        g.loc[ix, "mod_dur"] = bondmath.modified_duration(y, cpn, settle[ix], part["maturity"], int(fq))
    g["clean"] = g["dirty"] - g["accrued"]
    return g.sort_values(["bond_id", "date"]).reset_index(drop=True)


def amount_outstanding_asof(bonds: pd.DataFrame, amt: pd.DataFrame | None) -> np.ndarray:
    """Amount outstanding ($ thousands) as of each row's date; the offering amount when there's no history."""
    out = bonds["offering_amt"].to_numpy(float).copy()
    if amt is None or amt.empty:
        return out
    a = amt.dropna(subset=["effective_date"]).sort_values("effective_date")
    a = a.assign(issue_id=a["issue_id"].astype("int64"), effective_date=a["effective_date"].astype("datetime64[ns]"))
    left = bonds[["issue_id", "date"]].reset_index().assign(issue_id=lambda x: x["issue_id"].astype("int64"))
    j = pd.merge_asof(left.sort_values("date"), a, left_on="date", right_on="effective_date", by="issue_id",
                      direction="backward").set_index("index").reindex(bonds.index)
    hist = j["amount_outstanding"].to_numpy(float)
    return np.where(np.isfinite(hist), hist, out)


def issuer_index(vals: pd.DataFrame, ref: pd.DataFrame, amt: pd.DataFrame | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Total-return index of one issuer's bonds. Returns (daily index, monthly holdings)."""
    vals = vals.copy()
    vals = vals.merge(ref[["bond", "offering_date"]].rename(columns={"bond": "bond_id"}), on="bond_id")
    vals["amt_k"] = amount_outstanding_asof(vals, amt)
    days = pd.DatetimeIndex(sorted(vals["date"].unique()))
    per = days.to_period("M")
    month_ends = pd.Series(days, index=per).groupby(level=0).max()
    dirty = vals.pivot(index="date", columns="bond_id", values="dirty").reindex(days)
    n_cpn = vals.pivot(index="date", columns="bond_id", values="n_cpn").reindex(days)
    cpn_amt = (ref.set_index("bond")["coupon"] * 100 / ref.set_index("bond")["freq"])
    rows, holds = [], []
    value, cash = None, 0.0
    months = list(month_ends.index)
    for k in range(1, len(months)):
        prev_end, m = month_ends[months[k - 1]], months[k]
        snap = vals[vals["date"] == prev_end]
        elig = snap[(snap["age_days"] <= REBAL_MAX_AGE_DAYS) & (snap["years_to_mat"] >= MIN_YEARS_LEFT)
                    & (snap["amt_k"] >= MIN_AMOUNT_K) & (snap["offering_date"] <= prev_end)]
        if elig.empty:
            if value is not None:          # nothing eligible: hold cash (no return) until something is
                for d in days[per == m]:
                    rows.append({"date": d, "level": value, "n_holdings": 0})
            continue
        if value is None:
            value = 100.0
            rows.append({"date": prev_end, "level": value, "n_holdings": len(elig)})
        mv = elig["amt_k"] * elig["dirty"]
        w = (mv / mv.sum()).to_numpy()
        units = pd.Series(value * w / elig["dirty"].to_numpy(), index=elig["bond_id"].to_numpy())
        holds.append(pd.DataFrame({"month": str(m), "bond_id": units.index, "weight": w,
                                   "units_per_100": units.to_numpy() / value * 100}))
        cash = 0.0
        last_px = dirty.loc[prev_end, units.index]
        last_n = n_cpn.loc[prev_end, units.index]
        for d in days[per == m]:
            px = dirty.loc[d, units.index].fillna(last_px)       # an unpriced day carries the last price
            nc = n_cpn.loc[d, units.index].fillna(last_n)
            paid = (last_n - nc).clip(lower=0) * cpn_amt.reindex(units.index).to_numpy()
            cash += float((units * paid).sum())
            last_px, last_n = px, nc
            rows.append({"date": d, "level": float((units * px).sum()) + cash, "n_holdings": len(units)})
        value = rows[-1]["level"]
    idx = pd.DataFrame(rows)
    if idx.empty:
        return idx, pd.DataFrame()
    holds = pd.concat(holds, ignore_index=True)
    # market-value-weighted analytics of the holdings (yield, spread, duration, maturity) and today's prints
    hv = vals.assign(month=vals["date"].dt.to_period("M").astype(str)).merge(holds, on=["month", "bond_id"])
    hv["mv"] = hv["units_per_100"] * hv["dirty"]
    agg = hv.groupby("date").apply(lambda x: pd.Series({
        "yield": np.average(x["yield"], weights=x["mv"]), "spread_bp": np.average(x["spread_bp"], weights=x["mv"]),
        "duration": np.average(x["mod_dur"], weights=x["mv"]),
        "years_to_mat": np.average(x["years_to_mat"], weights=x["mv"]),
        "bonds_traded": int(x["traded_today"].sum()), "prints": int(x["prints"].sum())}), include_groups=False)
    idx = idx.merge(agg.reset_index(), on="date", how="left")
    first_month = idx["date"].iloc[0]
    base = vals[vals["date"] == first_month]
    base = base[base["bond_id"].isin(holds[holds["month"] == holds["month"].iloc[0]]["bond_id"])]
    if len(base):   # the base day (prior month end) uses the first month's holdings at their own weights
        bw = holds[holds["month"] == holds["month"].iloc[0]].set_index("bond_id")["weight"]
        b = base.set_index("bond_id")
        for c in ("yield", "spread_bp", "duration", "years_to_mat"):
            col = {"duration": "mod_dur"}.get(c, c)
            idx.loc[0, c] = float(np.average(b[col], weights=bw.reindex(b.index)))
        idx.loc[0, ["bonds_traded", "prints"]] = [int(b["traded_today"].sum()), int(b["prints"].sum())]
    idx["daily_return"] = idx["level"].pct_change()
    return idx, holds


def five_year_spread(vals: pd.DataFrame) -> pd.DataFrame:
    """Issuer 5y spread per day: weighted least-squares line s = a + b*ln(T) through its priced bonds with maturity
    in CDS_MATURITY_RANGE, evaluated at 5y (held flat beyond its shortest and longest bond)."""
    lo, hi = CDS_MATURITY_RANGE
    v = vals[(vals["years_to_mat"] >= lo) & (vals["years_to_mat"] <= hi)]
    out = []
    for d, x in v.groupby("date"):
        lt = np.log(x["years_to_mat"].to_numpy())
        s = x["spread_bp"].to_numpy()
        w = np.where(x["traded_today"], 1.0, 0.5)        # fresh marks count double
        target = np.clip(np.log(CDS_TENOR), lt.min(), lt.max())
        if np.ptp(lt) < 0.05:
            est = float(np.average(s, weights=w))
        else:
            b, a = np.polyfit(lt, s, 1, w=np.sqrt(w))
            est = float(a + b * target)
        out.append({"date": d, "spread_bp": max(est, CDS_MIN_SPREAD_BP), "n_bonds": len(x), "bonds_traded": int(x["traded_today"].sum())})
    return pd.DataFrame(out)


def protection_mark(spread_bp, rate):
    """(mark, risky annuity) of the CDS perp: 100 + (spread - 1%) x annuity, in points. Rises when credit worsens.

    The reference coupon stays at 1% whatever the rating. Quoting conventions move an issuer to a 5% coupon when it is
    downgraded to high yield; doing that here would move the mark about 16 points with no change in spread."""
    q = cds.cdx_quote(spread_bp, rate, "IG", CDS_TENOR, CDS_RECOVERY)
    assert q["coupon_bp"] == PERP_COUPON_BP
    return 100.0 + q["upfront_pct"], q["rpv01"]
