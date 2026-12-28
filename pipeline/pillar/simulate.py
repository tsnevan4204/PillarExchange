"""Simulate bond trades, run them through the real methodology, and write what the publisher and the app need.

    python -m pillar.simulate                          # write the default run
    python -m pillar.simulate --widen ORCL:100@3       # plus: Oracle widens 100bp at step 3
    python -m pillar.simulate --out DIR --steps 120    # both files to another folder

SIMULATED: trades and credit spreads. REAL: the Treasury curve up to its last date (then a random walk).

Outputs
  history.json   daily series and holdings up to the last real curve date, for charts
  steps.json     the prints the publisher posts onchain, one per simulated market day after that. Kept out of the
                 app's folder, so the site never serves prices that aren't onchain yet
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import bondmath, curve as curve_mod, issuers
from .universe import BY_TICKER, ISSUERS, bonds

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "app" / "public" / "sim"
STEPS_OUT = ROOT / "services" / "data"
SEED = 7
STEPS = 250
INSTITUTIONAL = 100_000


# ------------------------------------------------------------------ simulated market
def extend_curve(c: pd.DataFrame, steps: int, rng) -> pd.DataFrame:
    days = pd.bdate_range(c.index[-1] + pd.Timedelta(days=1), periods=steps)
    shift = np.cumsum(rng.normal(0, 0.0004, steps))
    new = pd.DataFrame(np.maximum(c.iloc[-1].to_numpy()[None, :] + shift[:, None], 0.001), index=days, columns=c.columns)
    return pd.concat([c, new])


def issuer_spreads(n: int, iss, rng) -> np.ndarray:
    """5-year spread path: log spread reverts slowly to its long-run level, with occasional jumps."""
    x = np.zeros(n)
    for t in range(1, n):
        jump = rng.normal(0, 0.09) if rng.random() < 0.015 else 0.0
        x[t] = x[t - 1] * 0.985 + rng.normal(0, iss.vol) + jump
    return iss.spread_bp * np.exp(x)


def simulate_trades(ref: pd.DataFrame, curve: pd.DataFrame, paths: dict, rng) -> pd.DataFrame:
    """Trade prints, retail ones with a markup, shaped like the feed's real input: (bond, date, price, size)."""
    days = curve.index
    rows = []
    for b in ref.itertuples():
        iss = BY_TICKER[b.ticker]
        live = (days >= b.offering_date) & (days < b.maturity)
        yrs = np.maximum(np.asarray((b.maturity - days).days) / 365.25, 0.05)
        own = np.zeros(len(days))
        for t in range(1, len(days)):
            own[t] = 0.9 * own[t - 1] + rng.normal(0, 0.012 * iss.spread_bp ** 0.7)
        spread = paths[b.ticker] + iss.slope_bp * np.log(yrs / 5) + own
        y = curve_mod.interp_curve(curve, days, yrs) + spread / 1e4
        settle = issuers.settle_dates(pd.Series(days))
        n, w = bondmath.period_structure(settle, pd.DatetimeIndex([b.maturity] * len(days)))
        clean = bondmath.dirty_price_from_yield(y, b.coupon, n, w) - bondmath.accrued_interest(b.coupon, w)
        k = rng.poisson(iss.trades_per_day * (b.offering_amt / 2e6) ** 0.5, len(days)) * live
        for t in np.nonzero(k)[0]:
            size = rng.choice([1e4, 5e4, 2.5e5, 2e6], k[t], p=[.45, .25, .2, .1])
            side = rng.choice([-1, 1], k[t])
            px = clean[t] + np.where(size < INSTITUTIONAL, 0.55, 0.05) * side + rng.normal(0, 0.04, k[t])
            rows.append(pd.DataFrame({"bond_id": b.bond, "trd_exctn_dt": days[t], "price": px, "size": size}))
    return pd.concat(rows, ignore_index=True)


def marks_from_trades(tr: pd.DataFrame, ref: pd.DataFrame, curve: pd.DataFrame) -> pd.DataFrame:
    """One mark per bond per day: median institutional print (else all prints), as yield and spread over Treasuries."""
    g = tr.assign(inst=tr["price"].where(tr["size"] >= INSTITUTIONAL)).groupby(["bond_id", "trd_exctn_dt"])
    m = g.agg(px_inst=("inst", "median"), px_all=("price", "median"), n=("price", "size")).reset_index()
    m = m.merge(ref[["bond", "ticker", "coupon", "maturity"]].rename(columns={"bond": "bond_id"}), on="bond_id")
    px = m["px_inst"].fillna(m["px_all"]).to_numpy()
    y = bondmath.ytm_from_clean_price(px, m["coupon"], issuers.settle_dates(m["trd_exctn_dt"]), m["maturity"])
    yrs = (m["maturity"] - m["trd_exctn_dt"]).dt.days / 365.25
    m["g_spread_bp"] = (y - curve_mod.interp_curve(curve, m["trd_exctn_dt"], yrs.to_numpy())) * 1e4
    return m.dropna(subset=["g_spread_bp"])


# ------------------------------------------------------------------ methodology
def bond_token_prices(vals: pd.DataFrame, ref: pd.DataFrame, base: pd.Timestamp) -> pd.DataFrame:
    """Price of a bond *token* per $100 face at `base`: coupons are reinvested in the token, so it never drops on a
    coupon date (how accumulating tokenized bonds work). Wide frame: dates x bonds."""
    d = vals.pivot(index="date", columns="bond_id", values="dirty").sort_index()
    n = vals.pivot(index="date", columns="bond_id", values="n_cpn").sort_index()
    cpn = ref.set_index("bond")["coupon"] * 100 / 2
    paid = (n.shift() - n).clip(lower=0) * cpn.reindex(d.columns)
    growth = ((d + paid.fillna(0)) / d.shift()).fillna(1.0)
    tr = growth.cumprod().where(d.notna())
    return tr / tr.loc[base] * d.loc[base]


def run(steps: int = STEPS, seed: int = SEED, widen: list[tuple[str, float, int]] = ()) -> dict:
    ref = bonds()
    real = curve_mod.load()
    ss = np.random.SeedSequence(seed).spawn(2 + len(ISSUERS))
    curve = extend_curve(real, steps, np.random.default_rng(ss[0]))
    days = curve.index
    last_real = real.index[-1]
    first_step = len(real)
    paths = {i.ticker: issuer_spreads(len(days), i, np.random.default_rng(s)) for i, s in zip(ISSUERS, ss[2:])}
    for t, bp, at in widen:
        paths[t] = paths[t] + np.where(np.arange(len(days)) >= first_step + at - 1, bp, 0.0)
    marks = marks_from_trades(simulate_trades(ref, curve, paths, np.random.default_rng(ss[1])), ref, curve)
    out = {"curve": curve, "last_real": last_real, "ref": ref, "issuers": {}}
    for iss in ISSUERS:
        r = ref[ref["ticker"] == iss.ticker]
        mk = marks[marks["ticker"] == iss.ticker]
        fac = issuers.spread_factor(mk, days)
        vals = issuers.bond_values(mk, fac, r, curve, days)
        idx, holds = issuers.issuer_index(vals, r)
        sp = issuers.five_year_spread(vals).set_index("date").reindex(days).ffill()
        rate = curve_mod.interp_curve(curve, days, np.full(len(days), issuers.CDS_TENOR))
        mark, annuity = issuers.protection_mark(sp["spread_bp"].to_numpy(), rate)
        cds = sp.assign(mark=mark, rpv01=annuity)
        out["issuers"][iss.ticker] = {"index": idx.set_index("date"), "holdings": holds, "cds": cds, "values": vals,
                                      "tokens": bond_token_prices(vals, r, last_real)}
    return out


# ------------------------------------------------------------------ export
def _f(v, k=6):
    return None if v is None or not np.isfinite(v) else round(float(v), k)


def weights_after(p: dict, day: pd.Timestamp) -> dict:
    """Index weights set at the close of `day` (a month end), i.e. next month's holdings."""
    nxt = str((day + pd.offsets.MonthBegin(1)).to_period("M"))
    h = p["holdings"]
    h = h[h["month"] == nxt]
    return {b: _f(w, 8) for b, w in zip(h["bond_id"], h["weight"])}


def current_weights(p: dict, day: pd.Timestamp) -> dict:
    """What the index holds by value on `day` (weights drift from the month-start ones as prices move)."""
    h = p["holdings"]
    h = h[h["month"] == str(day.to_period("M"))].set_index("bond_id")["units_per_100"]
    v = p["values"][p["values"]["date"] == day].set_index("bond_id")["dirty"]
    mv = (h * v).dropna()
    return {b: _f(w, 8) for b, w in (mv / mv.sum()).items()}


def export(res: dict, out: Path = OUT, steps_out: Path | None = None) -> tuple[dict, dict]:
    last, ref, days = res["last_real"], res["ref"], res["curve"].index
    hist = {"simulated": True, "method": issuers.METHOD_VERSION, "asof": str(last.date()), "issuers": []}
    for iss in ISSUERS:
        p = res["issuers"][iss.ticker]
        i = p["index"]
        i = i[i.index <= last].dropna(subset=["yield"])
        c = p["cds"].reindex(i.index)
        w = current_weights(p, last)
        v = p["values"][p["values"]["date"] == last].set_index("bond_id")
        terms = ref.set_index("bond")

        def bond(b, weight, v=v, terms=terms):
            return {"id": b, "weight": weight, "coupon": _f(terms.loc[b, "coupon"] * 100, 3),
                    "maturity": str(terms.loc[b, "maturity"].date()), "size_m": _f(terms.loc[b, "offering_amt"] / 1000, 0),
                    "price": _f(v.loc[b, "clean"], 3), "yield": _f(v.loc[b, "yield"] * 100, 3),
                    "spread": _f(v.loc[b, "spread_bp"], 1), "duration": _f(v.loc[b, "mod_dur"], 2)}

        hist["issuers"].append({
            "ticker": iss.ticker, "name": iss.name, "group": iss.group, "rating": iss.rating,
            "t": [str(d.date()) for d in i.index],
            "price": [_f(x, 4) for x in i["level"]], "yield": [_f(x * 100, 4) for x in i["yield"]],
            "duration": [_f(x, 3) for x in i["duration"]], "spread": [_f(x, 2) for x in c["spread_bp"]],
            "mark": [_f(x, 4) for x in c["mark"]],
            "bonds": [bond(b, w[b]) for b in sorted(w, key=w.get, reverse=True)],
            # still have a token and a feed, but matured out of the basket before launch
            "left": [bond(b, 0) for b in sorted(p["tokens"].loc[last].dropna().index) if b not in w]})
    steps = []
    fut = days[days >= last]                       # step 0 is the last real day: the launch print
    for k, d in enumerate(fut):
        feeds, reb = {}, {}
        month_end = k + 1 < len(fut) and fut[k + 1].month != d.month
        for iss in ISSUERS:
            p, t = res["issuers"][iss.ticker], iss.ticker
            i, c = p["index"].loc[d], p["cds"].loc[d]
            n = int(i["bonds_traded"])
            st = 0 if n else 1
            for name, val in ((f"PILLAR.{t}.PRICE", i["level"]), (f"PILLAR.{t}.YIELD", i["yield"] * 100),
                              (f"PILLAR.{t}.DURATION", i["duration"]), (f"CDS.{t}.5Y.SPREAD", c["spread_bp"]),
                              (f"CDS.{t}.5Y.MARK", c["mark"])):
                feeds[name] = [_f(val), st, n]
            for b, px in p["tokens"].loc[d].dropna().items():
                feeds[f"BOND.{b}"] = [_f(px), st, n]
            if month_end:
                reb[t] = weights_after(p, d)
        steps.append({"k": k, "date": str(d.date()), "feeds": feeds, **({"rebalance": reb} if reb else {})})
    st = {"simulated": True, "method": issuers.METHOD_VERSION, "steps": steps,
          "launch_weights": {i.ticker: current_weights(res["issuers"][i.ticker], last) for i in ISSUERS}}
    steps_out = steps_out or out
    out.mkdir(parents=True, exist_ok=True)
    steps_out.mkdir(parents=True, exist_ok=True)
    (out / "history.json").write_text(json.dumps(hist, separators=(",", ":")))
    (steps_out / "steps.json").write_text(json.dumps(st, separators=(",", ":")))
    return hist, st


def parse_widen(s: str) -> tuple[str, float, int]:
    t, rest = s.split(":")
    bp, at = rest.split("@")
    if t not in BY_TICKER or int(at) < 1:
        raise argparse.ArgumentTypeError(f"bad scenario {s!r}: use TICKER:BP@STEP with STEP >= 1")
    return t, float(bp), int(at)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path)
    ap.add_argument("--steps", type=int, default=STEPS)
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--widen", type=parse_widen, action="append", default=[], metavar="TICKER:BP@STEP")
    a = ap.parse_args()
    out, steps_out = (a.out, a.out) if a.out else (OUT, STEPS_OUT)
    hist, st = export(run(a.steps, a.seed, a.widen), out, steps_out)
    for i in hist["issuers"]:
        print(f"{i['ticker']}: {len(i['bonds'])} bonds, price {i['price'][-1]:.2f}, yield {i['yield'][-1]:.2f}%, "
              f"spread {i['spread'][-1]:.0f}bp, mark {i['mark'][-1]:.2f}, duration {i['duration'][-1]:.2f}")
    print(f"{len(st['steps'])} steps from {st['steps'][0]['date']} -> {steps_out}")


if __name__ == "__main__":
    main()
