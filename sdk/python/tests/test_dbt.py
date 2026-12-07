"""dbt projects as steps: a step per model on DuckDB (needs dbt-duckdb to compile)."""

from __future__ import annotations

import json
import shutil

import pytest

import moksha as mk
from moksha import _model

pytest.importorskip("duckdb")
pytest.importorskip("dbt.cli.main", reason="needs dbt-duckdb")

import dbt_pipelines  # noqa: E402 - compiles tests/dbt/shop and defines its steps
from conftest import SDK, start_worker, stop, wait  # noqa: E402
from test_sql import data_version  # noqa: E402

PROJECT = SDK / "tests" / "dbt" / "shop"
shop = dbt_pipelines.shop


def keys(uids):
    return [shop._nodes[u].key for u in uids]


def orders_csv(*rows):
    return "order_id,region,amount\n" + "".join(f"{i},{r},{a}\n" for i, r, a in rows)


# --- the definition ----------------------------------------------------------


def test_a_step_per_model_and_seed_and_their_tests():
    assert sorted(shop.steps) == ["regions", "revenue", "stg_orders"], "the ephemeral model is inlined"
    assert {k: d.name for k, d in shop.datasets.items()} == {
        "regions": "dbttest.regions", "revenue": "dbttest.revenue", "stg_orders": "dbttest.stg_orders"}
    assert sorted(shop.tests) == ["revenue", "stg_orders"]
    d = _model.STEPS["dbttest.revenue"]
    assert d.output == mk.Dataset("dbttest.revenue") and d.memo == "fingerprint", "reused by default"
    assert d.parts()["dbt"]["reads"] == {"regions": ["dev", "main", "regions"],
                                         "stg_orders": ["dev", "main", "stg_orders"]}
    assert _model.STEPS["dbttest.revenue:tests"].output is None
    assert _model.PIPELINES["dbttest"].title == "dbt: dbttest"


def test_the_build_says_its_steps_before_it_runs():
    assert _model.PIPELINES["dbttest"].planned() == [
        {"name": "dbttest.regions", "dataset": "dbttest.regions", "kind": "dbt"},
        {"name": "dbttest.stg_orders", "dataset": "dbttest.stg_orders", "kind": "dbt"},
        {"name": "dbttest.revenue", "dataset": "dbttest.revenue", "kind": "dbt", "after": ["dbttest.regions", "dbttest.stg_orders"]},
        {"name": "dbttest.stg_orders:tests", "kind": "dbt", "after": ["dbttest.stg_orders"]},
        {"name": "dbttest.revenue:tests", "kind": "dbt", "after": ["dbttest.regions", "dbttest.revenue"]},
    ]
    assert _model.PIPELINES["dbt_daily"].planned() == [
        {"name": "dbt_orders", "dataset": "dbttest.orders"},
        {"name": "dbttest", "kind": "run", "after": ["dbt_orders"]},
    ], "pipeline code: read from it"


def test_its_steps_are_part_of_the_build():
    # The server keeps a build's pipeline info as first registered: the same
    # code registered by an SDK that didn't say the steps yet must be
    # another build, or the server never learns them.
    from moksha import worker

    d = _model.PIPELINES["dbttest"]
    with_steps = worker.build_id()
    steps, d.steps = d.steps, []
    try:
        assert worker.build_id() != with_steps
    finally:
        d.steps = steps
    assert worker.build_id() == with_steps


def test_selection():
    assert keys(shop.select()) == ["regions", "stg_orders", "revenue"], "in build order"
    assert keys(shop.select("revenue")) == ["revenue"]
    assert keys(shop.select("+revenue")) == ["regions", "stg_orders", "revenue"]
    assert keys(shop.select("stg_orders+")) == ["stg_orders", "revenue"]
    assert keys(shop.select("tag:daily")) == ["revenue"]
    assert keys(shop.select("regions stg_orders")) == ["regions", "stg_orders"], "a space is or"
    assert keys(shop.select("+revenue,stg_orders+")) == ["stg_orders", "revenue"], "a comma is and"
    assert keys(shop.select("path:models")) == ["stg_orders", "revenue"]
    assert keys(shop.select("", exclude="regions")) == ["stg_orders", "revenue"]
    with pytest.raises(ValueError, match="no model or seed 'nope'"):
        shop.select("nope")


def test_definition_errors_come_together():
    with pytest.raises(ValueError) as e:
        mk.dbt.project(str(PROJECT), compile=False, name="dbterr",
                       sources={"raw.order": "x", "raw.orders": mk.Dataset("y", partition="day")})
    msg = str(e.value)
    assert "sources='raw.order': the project has no source 'raw.order' (it has raw.orders)" in msg
    assert "y is partitioned by day" in msg
    assert "source raw.orders isn't mapped to a dataset" in msg
    with pytest.raises(ValueError, match="no dbt_project.yml"):
        mk.dbt.project("tests", compile=False)


# --- the steps, called directly ------------------------------------------------


def test_models_and_seeds_called_directly(tmp_path):
    regions = shop.steps["regions"]()
    assert regions.fetchall() == [("eu", "Europe"), ("us", "United States")]
    orders = data_version(tmp_path, "orders", {"orders.csv": orders_csv((1, "eu", 10), (2, "us", 20), (3, "eu", -1))})
    stg = shop.steps["stg_orders"](inputs={"raw.orders": orders})
    assert stg.fetchall() == [(1, "eu", 10), (2, "us", 20), (3, "eu", -1)]

    stg_v = data_version(tmp_path, "stg", {"o.csv": orders_csv((1, "eu", 10), (2, "us", 20), (3, "eu", -1))})
    reg_v = data_version(tmp_path, "reg", {"r.csv": "code,name\neu,Europe\nus,United States\n"})
    rev = shop.steps["revenue"](inputs={"stg_orders": stg_v, "regions": reg_v})
    assert rev.fetchall() == [("eu", "Europe", 10), ("us", "United States", 20)], "the ephemeral model's filter too"
    with pytest.raises(TypeError, match=r"want inputs \['regions', 'stg_orders'\], got \['stg_orders'\]"):
        shop.steps["revenue"](inputs={"stg_orders": stg_v})


def test_tests_called_directly(tmp_path):
    ok = data_version(tmp_path, "ok", {"o.csv": orders_csv((1, "eu", 10), (2, "us", 20))})
    assert shop.tests["stg_orders"](inputs={"stg_orders": ok}) == {"passed": 2, "warned": {}}
    dup = data_version(tmp_path, "dup", {"o.csv": orders_csv((1, "eu", 10), (1, "us", 20), (2, "us", 1))})
    with pytest.raises(mk.NonRetryable, match=r"1 of 2 tests failed: unique_stg_orders_order_id \(1 failing row\)"):
        shop.tests["stg_orders"](inputs={"stg_orders": dup})

    reg = data_version(tmp_path, "reg", {"r.csv": "code,name\neu,Europe\nus,United States\n"})
    rev = data_version(tmp_path, "rev", {"r.csv": "region,name,revenue\neu,Europe,\nus,United States,5\n"})
    got = shop.tests["revenue"](inputs={"revenue": rev, "regions": reg})
    assert got == {"passed": 2, "warned": {"not_null_revenue_revenue": 1}}, "severity warn doesn't fail"


def test_code_versions_follow_the_compiled_sql(tmp_path):
    copy = tmp_path / "shop"
    shutil.copytree(PROJECT, copy, ignore=shutil.ignore_patterns("target", "logs", "*.duckdb"))
    sources = {"raw.orders": "dbtcopy.orders"}
    before = mk.dbt.project(str(copy), name="dbtcopy", sources=sources)
    versions = {k: f.__moksha_step__.code_version() for k, f in before.steps.items()}
    graph = _model.PIPELINES["dbtcopy"].code_version()

    (copy / "models" / "revenue.sql").write_text((copy / "models" / "revenue.sql").read_text()
                                                 .replace("sum(o.amount)", "sum(o.amount) * 1"))
    after = mk.dbt.project(str(copy), name="dbtcopy", sources=sources)  # compiles again: the manifest is older
    now = {k: f.__moksha_step__.code_version() for k, f in after.steps.items()}
    assert now["revenue"] != versions["revenue"]
    assert {k: v for k, v in now.items() if k != "revenue"} == {k: v for k, v in versions.items() if k != "revenue"}
    assert _model.PIPELINES["dbtcopy"].code_version() == graph, "the graph didn't change"


# --- through moksha dev --------------------------------------------------------


@pytest.fixture(scope="module")
def dbt_worker(server, tmp_path_factory):
    proc = start_worker(server, "dbt_pipelines", SDK / "tests", tmp_path_factory.mktemp("dbt") / "worker.log")
    yield mk.Client(server)
    stop(proc)


def steps_of(client, run_id):
    return {s["name"]: s for s in client.get_run(run_id).get("steps", [])}


def test_the_server_knows_the_steps_before_a_run(dbt_worker):
    pipelines = {p["name"]: p for p in dbt_worker.call("RunService", "ListPipelines", {})["pipelines"]}
    steps = pipelines["dbttest"]["steps"]
    assert [s["name"] for s in steps] == [s["name"] for s in _model.PIPELINES["dbttest"].planned()]
    assert steps[2] == {"name": "dbttest.revenue", "dataset": "dbttest.revenue", "kind": "dbt",
                        "after": ["dbttest.regions", "dbttest.stg_orders"]}
    assert pipelines["dbt_daily"]["steps"][1] == {"name": "dbttest", "kind": "run", "after": ["dbt_orders"]}


def test_a_build_reuses_what_didnt_change(dbt_worker):
    client = dbt_worker

    def build(rows, select=""):
        h = wait(client, client.start_run("dbt_daily", {"rows": rows, "select": select}), timeout=60)
        assert h["status"] == "completed", json.dumps(h, indent=1)[:3000]
        return json.loads(h["resultJson"])

    first = build([[1, "eu", 10], [2, "us", 20]])
    assert sorted(first["versions"]) == ["regions", "revenue", "stg_orders"]
    assert first["reused"] == [] and first["tested"] == ["stg_orders", "revenue"]
    got = client.call("CatalogService", "GetDataVersion", {"id": first["versions"]["revenue"]})
    edges = sorted(e["name"] for e in got["upstream"]["edges"])
    assert edges == ["inputs/raw.orders", "inputs/regions", "inputs/stg_orders"], "lineage through the models"

    again = build([[1, "eu", 10], [2, "us", 20]])
    assert sorted(again["reused"]) == ["regions", "revenue", "stg_orders"], "nothing changed"
    assert again["versions"] == first["versions"]

    changed = build([[1, "eu", 10], [2, "us", 25]])
    assert changed["reused"] == ["regions"], "new orders: what reads them builds again"

    only = build([[1, "eu", 11], [2, "us", 25]], select="stg_orders")
    assert list(only["versions"]) == ["stg_orders"] and only["tested"] == ["stg_orders"]


def test_a_failed_test_stops_what_depends_on_it(dbt_worker):
    client = dbt_worker
    h = wait(client, client.start_run("dbt_daily", {"rows": [[1, "eu", 10], [1, "us", 20]]}), timeout=60)
    assert h["status"] == "failed"
    # The orders were saved; build the project on its own to see its steps.
    run_id = client.start_run("dbttest", {})
    assert wait(client, run_id, timeout=60)["status"] == "failed"
    steps = steps_of(client, run_id)
    assert "unique_stg_orders_order_id (1 failing row)" in steps["dbttest.stg_orders:tests"].get("message", "")
    assert "dbttest.revenue" not in steps, "revenue reads stg_orders: never started"
