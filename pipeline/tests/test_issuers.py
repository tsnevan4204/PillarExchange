"""Issuer index and single-name CDS feed, on synthetic bonds where the right answer is known."""
import numpy as np
import pandas as pd
import pytest

from pillar import issuers

TENORS = [1 / 12, .25, .5, 1, 2, 3, 5, 7, 10, 20, 30]


def flat_curve(days, level=0.04):
    return pd.DataFrame({t: np.full(len(days), level) for t in TENORS}, index=days)


def ref_row(bond, coupon, maturity, offered="2020-01-01", amount=1_000_000.0, issue_id=1):
    return {"bond": bond, "issue_id": issue_id, "coupon": coupon, "maturity": pd.Timestamp(maturity),
            "offering_date": pd.Timestamp(offered), "freq": 2, "offering_amt": amount, "rule_144a": "N",
            "ticker": "TEST"}


def marks_for(ref, days, spread_fn, every=1):
    rows = []
    for k, d in enumerate(days):
        for r in ref.itertuples():
            if d >= r.offering_date and k % every == 0:
                rows.append({"bond_id": r.bond, "trd_exctn_dt": d, "g_spread_bp": spread_fn(r.bond, k), "n": 3})
    return pd.DataFrame(rows)


def run(ref, days, spread_fn, every=1, level=0.04):
    curve = flat_curve(days, level)
    mk = marks_for(ref, days, spread_fn, every)
    fac = issuers.spread_factor(mk, days)
    vals = issuers.bond_values(mk, fac, ref, curve, days)
    return vals, *issuers.issuer_index(vals, ref)


def test_par_bond_total_return_is_its_coupon():
    days = pd.bdate_range("2023-01-02", "2024-01-31")
    ref = pd.DataFrame([ref_row("A", 0.05, "2033-01-15")])
    vals, idx, holds = run(ref, days, lambda c, k: 100.0)          # 4% Treasury + 100bp = 5% yield = coupon
    assert idx["yield"].dropna().to_numpy() == pytest.approx(0.05, abs=1e-9)
    assert idx["date"].iloc[0] == pd.Timestamp("2023-01-31") and idx["date"].iloc[-1] == pd.Timestamp("2024-01-31")
    one_year = idx["level"].iloc[-1] / 100 - 1
    assert 0.0495 < one_year < 0.0510                               # 5% coupon, semiannual, reinvested monthly
    # coupons were paid as cash: two coupons of 2.5 points per bond held
    assert vals["n_cpn"].diff().clip(upper=0).sum() <= -2


def test_spread_widening_loses_duration_times_move():
    days = pd.bdate_range("2023-01-02", "2023-03-31")
    ref = pd.DataFrame([ref_row("A", 0.05, "2033-01-15")])
    jump = 40
    vals, idx, _ = run(ref, days, lambda c, k: 100.0 + (jump if k >= 40 else 0))
    d = idx.set_index("date")
    t = days[40]
    dur = d["duration"].loc[days[39]]
    r = d["level"].loc[t] / d["level"].loc[days[39]] - 1
    assert r == pytest.approx(-dur * jump / 1e4, rel=0.06)            # convexity and a day's carry aside


def test_roll_drops_short_bonds_and_adds_new_issues():
    days = pd.bdate_range("2023-01-02", "2024-06-28")
    ref = pd.DataFrame([ref_row("SHORT", 0.04, "2024-09-15", issue_id=1),
                        ref_row("LONG", 0.05, "2030-01-15", issue_id=2),
                        ref_row("NEW", 0.06, "2033-01-15", offered="2023-06-14", issue_id=3)])
    _, idx, holds = run(ref, days, lambda c, k: 100.0)
    by_month = holds.groupby("month")["bond_id"].apply(set)
    assert by_month["2023-02"] == {"SHORT", "LONG"}
    assert "NEW" not in by_month["2023-06"] and "NEW" in by_month["2023-07"]      # joins after its first month-end
    assert "SHORT" in by_month["2023-09"] and "SHORT" not in by_month["2023-10"]  # < 1 year left at end-Sep 2023
    assert holds.groupby("month")["weight"].sum().to_numpy() == pytest.approx(1.0)


def test_weights_are_market_value():
    days = pd.bdate_range("2023-01-02", "2023-03-31")
    ref = pd.DataFrame([ref_row("A", 0.05, "2030-01-15", amount=3_000_000.0, issue_id=1),
                        ref_row("B", 0.05, "2030-01-15", amount=1_000_000.0, issue_id=2)])
    _, _, holds = run(ref, days, lambda c, k: 100.0)
    w = holds[holds["month"] == "2023-02"].set_index("bond_id")["weight"]
    assert w["A"] == pytest.approx(0.75) and w["B"] == pytest.approx(0.25)


def test_stale_bonds_follow_the_issuer_move():
    """B trades every 5th day; on the days between, its spread must move with A (the issuer factor)."""
    days = pd.bdate_range("2023-01-02", "2023-06-30")
    rng = np.random.default_rng(0)
    common = np.cumsum(rng.normal(0, 3, len(days)))
    ref = pd.DataFrame([ref_row("A", 0.05, "2030-01-15", issue_id=1), ref_row("B", 0.06, "2032-01-15", issue_id=2)])
    level = {"A": 80.0, "B": 130.0}
    curve = flat_curve(days)
    mk = marks_for(ref, days, lambda c, k: level[c] + common[k])
    mk = mk[(mk["bond_id"] == "A") | (mk["trd_exctn_dt"].isin(days[::5]))]
    vals = issuers.bond_values(mk, issuers.spread_factor(mk, days), ref, curve, days)
    b = vals[vals["bond_id"] == "B"].set_index("date")["spread_bp"]
    assert b.to_numpy() == pytest.approx(130.0 + common, abs=1e-6)


def test_five_year_spread_reads_the_curve():
    d = pd.Timestamp("2024-01-02")
    T = np.array([2.0, 3.0, 7.0, 10.0])
    s = 50 + 30 * np.log(T)
    vals = pd.DataFrame({"date": d, "years_to_mat": T, "spread_bp": s, "traded_today": True})
    assert issuers.five_year_spread(vals)["spread_bp"].iloc[0] == pytest.approx(50 + 30 * np.log(5))
    # one bond, or all bonds at about one maturity: the curve is flat at their spread
    one = vals.iloc[[1]]
    assert issuers.five_year_spread(one)["spread_bp"].iloc[0] == pytest.approx(s[1])


def test_five_year_spread_never_goes_below_the_floor():
    """Very safe issuers' bonds can trade through Treasuries; a CDS spread still can't be negative."""
    vals = pd.DataFrame({"date": pd.Timestamp("2024-04-24"), "years_to_mat": [2.0, 8.0],
                         "spread_bp": [-12.0, -5.0], "traded_today": True})
    sp = issuers.five_year_spread(vals)
    assert sp["spread_bp"].iloc[0] == issuers.CDS_MIN_SPREAD_BP
    assert np.isfinite(issuers.protection_mark(sp["spread_bp"].to_numpy(), 0.04)[0]).all()
