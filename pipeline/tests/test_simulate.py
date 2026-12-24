"""The simulated market through the real methodology, and the files the publisher and app read."""
import json

import numpy as np
import pytest

from pillar import issuers, simulate
from pillar.universe import ISSUERS, bonds


@pytest.fixture(scope="module")
def base():
    return simulate.run(steps=40)


@pytest.fixture(scope="module")
def files(base, tmp_path_factory):
    out = tmp_path_factory.mktemp("sim")
    simulate.export(base, out)
    return json.loads((out / "history.json").read_text()), json.loads((out / "steps.json").read_text())


def test_mark_matches_hand_checked_cds_values():
    m, a = issuers.protection_mark(np.array([50.0, 100.0, 400.0, 800.0]), np.full(4, 0.04))
    assert a == pytest.approx([4.42, 4.333, 3.859, 3.332], abs=0.01)
    assert m[1] == pytest.approx(100.0, abs=1e-9)
    assert 100 * (issuers.protection_mark(160.0, 0.04)[0] - issuers.protection_mark(60.0, 0.04)[0]) == pytest.approx(430, abs=3)


def test_mark_rises_with_spread_and_has_no_jump_at_high_yield():
    s = np.arange(1.0, 1500.0)
    m, _ = issuers.protection_mark(s, np.full(len(s), 0.04))
    d = np.diff(m)
    assert (d > 0).all() and d.max() < 0.06


def test_pipeline_recovers_the_spread_it_was_given():
    """Median CDS spread out must match the simulated spread in, despite markups and noise."""
    res = simulate.run(steps=5)
    for i in ISSUERS:
        s = res["issuers"][i.ticker]["cds"]["spread_bp"].iloc[-200:]
        assert s.median() == pytest.approx(i.spread_bp, rel=0.35)


def test_widening_scenario_moves_only_that_issuer(base):
    hit = simulate.run(steps=40, widen=[("ORCL", 100, 3)])
    a, b = base["issuers"], hit["issuers"]
    last = base["last_real"]
    d = b["ORCL"]["cds"]["spread_bp"] - a["ORCL"]["cds"]["spread_bp"]
    day = d.index[d.index > last]
    # the issuer factor is fitted over all days at once, so untraded past days are restated by ~0.001bp
    assert np.abs(d[d.index <= last]).max() < 0.01 and np.abs(d[day[:2]]).max() < 5
    assert d[day[2]] == pytest.approx(100, abs=6)
    assert a["AAPL"]["cds"]["mark"].to_numpy() == pytest.approx(b["AAPL"]["cds"]["mark"].to_numpy(), abs=1e-6)
    drop = b["ORCL"]["index"]["level"][day[2]] / a["ORCL"]["index"]["level"][day[2]] - 1
    dur = a["ORCL"]["index"]["duration"][day[2]]
    assert drop == pytest.approx(-dur * 0.01, rel=0.12)


def test_basket_of_tokens_at_index_weights_tracks_the_index(base):
    """A vault that buys the bond tokens at index weights and rebalances monthly must follow the index."""
    for i in ISSUERS:
        p = base["issuers"][i.ticker]
        idx = p["index"]["level"]
        days = idx.index[idx.index >= base["last_real"]]
        w = simulate.current_weights(p, days[0])
        px = p["tokens"]
        units = {b: 100 * x / px.loc[days[0], b] for b, x in w.items()}
        nav = [100.0]
        for d0, d1 in zip(days[:-1], days[1:]):
            if d1.month != d0.month:
                v = sum(u * px.loc[d0, b] for b, u in units.items())
                units = {b: v * x / px.loc[d0, b] for b, x in simulate.weights_after(p, d0).items()}
            nav.append(sum(u * px.loc[d1, b] for b, u in units.items()))
        bench = (idx[days] / idx[days[0]] * 100).to_numpy()
        assert np.array(nav) == pytest.approx(bench, rel=0.002)


def test_export_is_complete_deterministic_and_marked_simulated(files, tmp_path):
    hist, st = files
    assert hist["simulated"] is True and st["simulated"] is True
    simulate.export(simulate.run(steps=40), tmp_path)
    assert json.loads((tmp_path / "steps.json").read_text()) == st
    for s in st["steps"]:
        for i in ISSUERS:
            for n in (f"PILLAR.{i.ticker}.PRICE", f"PILLAR.{i.ticker}.YIELD", f"PILLAR.{i.ticker}.DURATION",
                      f"CDS.{i.ticker}.5Y.SPREAD", f"CDS.{i.ticker}.5Y.MARK"):
                v, status, n_in = s["feeds"][n]
                assert v > 0 and status == (0 if n_in else 1)
    for w in [st["launch_weights"], *[s["rebalance"] for s in st["steps"] if "rebalance" in s]]:
        for t, x in w.items():
            assert sum(x.values()) == pytest.approx(1, abs=1e-6)


def test_history_and_steps_join_up(files):
    hist, st = files
    for i in hist["issuers"]:
        assert st["steps"][0]["date"] == i["t"][-1]
        assert st["steps"][0]["feeds"][f"PILLAR.{i['ticker']}.PRICE"][0] == pytest.approx(i["price"][-1], abs=1e-3)


def test_no_real_bond_identifiers():
    """Bond ids are ours: ticker and year, never a 9-character CUSIP."""
    assert bonds()["bond"].str.match(r"^[A-Z]{4}-20\d\d$").all()


def test_bad_scenarios_are_rejected():
    for s in ("NOPE:10@1", "AAPL:10@0"):
        with pytest.raises(Exception):
            simulate.parse_widen(s)


def test_marks_used_by_the_contract_tests_are_ours():
    from pathlib import Path
    f = json.loads((Path(__file__).parents[2] / "test" / "pillar" / "marks.json").read_text())
    for s, m in f.items():
        assert issuers.protection_mark(float(s), 0.04)[0] == pytest.approx(m, abs=1e-7)
