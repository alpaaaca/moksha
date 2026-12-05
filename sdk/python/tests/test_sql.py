"""SQL steps (mk.sql): templates, code versions, the sandbox, and a run on a real worker."""

import datetime as dt
import hashlib
import inspect
import json

import pytest

import moksha as mk
from moksha import _model, _sql, testing

from conftest import SDK, start_worker, stop, wait

duckdb = pytest.importorskip("duckdb")

import sql_pipelines  # noqa: E402 - defines the steps the tests below call


def data_version(tmp_path, name: str, files: dict[str, str | bytes]) -> mk.DataVersion:
    """A data version as the server commits it: files under data/, a manifest."""
    data = tmp_path / name / "data"
    data.mkdir(parents=True)
    listed = []
    for path, content in files.items():
        p = data / path
        p.write_bytes(content.encode() if isinstance(content, str) else content)
        listed.append({"path": path, "size": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()})
    manifest = tmp_path / name / "manifest.json"
    manifest.write_text(json.dumps({"data": data.as_uri() + "/", "files": listed}))
    return mk.DataVersion(id=name, location=manifest.as_uri())


ORDERS_CSV = "day,region,amount\n2026-10-24,eu,10\n2026-10-24,us,20\n2026-10-24,eu,5\n2026-10-25,eu,99\n"


# --- templates ---------------------------------------------------------------


def test_parse():
    parts = _sql.parse('select * from {{ input("a") }} join {{input(\'b\')}} where d = {{ partition }}', "q.sql")
    assert [p.input for p in parts if p.input] == ["a", "b"]
    assert [p.arg for p in parts if p.arg] == ["partition"]
    assert "".join(p.text for p in parts) == "select * from  join  where d = "


def test_parse_reports_every_problem_with_its_line():
    with pytest.raises(ValueError) as e:
        _sql.parse("select 1\nfrom {{ ref('x') }}\nwhere a = }}\nand {{ 1 + 1 }}", "q.sql")
    msg = str(e.value)
    assert "q.sql:2: {{ ref('x') }}" in msg
    assert "q.sql:3: a stray }}" in msg
    assert "q.sql:4: {{ 1 + 1 }}" in msg


@pytest.mark.parametrize("value, sql", [
    (None, "NULL"), (True, "TRUE"), (3, "3"), (2.5, "2.5"), ("it's", "'it''s'"),
    (dt.date(2026, 10, 24), "DATE '2026-10-24'"),
    (dt.datetime(2026, 10, 24, 3, 0), "TIMESTAMP '2026-10-24 03:00:00'"),
    (dt.datetime(2026, 10, 24, 3, 0, tzinfo=dt.UTC), "TIMESTAMPTZ '2026-10-24 03:00:00+00:00'"),
])
def test_literals(value, sql):
    assert _sql.literal(value, "x") == sql


def test_no_literal_for_other_values():
    with pytest.raises(TypeError, match="a list can't go into SQL"):
        _sql.literal([1], "x")
    with pytest.raises(ValueError, match="no SQL literal"):
        _sql.literal(float("nan"), "x")


# --- defining a SQL step -------------------------------------------------------


def test_the_step_and_its_arguments():
    d = _model.step_def(sql_pipelines.revenue)
    assert d.name == "sql_revenue"
    assert d.memo == "fingerprint", "SQL steps are reused by default"
    assert d.output == sql_pipelines.REVENUE
    params = inspect.signature(sql_pipelines.revenue).parameters
    assert list(params) == ["orders", "day"]
    assert all(p.kind is inspect.Parameter.KEYWORD_ONLY for p in params.values())
    assert list(inspect.signature(sql_pipelines.top_region).parameters) == ["revenue", "min_revenue"]


def test_code_version_is_the_sql_and_duckdb():
    d = _model.step_def(sql_pipelines.revenue)
    v = d.code_version()
    assert v.startswith("sql-")
    parts = d.parts()
    assert parts["engine"] == "duckdb" and parts["duckdb"] == duckdb.__version__
    assert list(parts["sql"]) == ["tests/sql/revenue.sql"]
    assert v != _model.step_def(sql_pipelines.top_region).code_version()

    other = _sql.SqlStepDef(name="x", fn=d.fn, memo="", output=None, version=None, deps=())
    other.sql_path, other.root = d.sql_path, d.root
    other.sql_text = d.sql_text + "\n-- a comment"
    assert other.code_version() != v, "any change to the SQL file is a new code version"
    other2 = _sql.SqlStepDef(name="x", fn=d.fn, memo="", output=None, version=None, deps=("tests/sql/top_region.sql",))
    other2.sql_path, other2.root, other2.sql_text = d.sql_path, d.root, d.sql_text
    assert other2.code_version() not in (v, other.code_version()), "deps= files count"


def test_reuse_and_settings_can_be_given():
    s = mk.sql("tests/sql/top_region.sql", name="sql_top_region_never", inputs={"revenue": None}, reuse=False,
               timeout="5m", retry=2, queue="sql")
    d = _model.step_def(s)
    assert (d.memo, d.timeout, d.retry.limit, d.queue) == ("never", 300.0, 2, "sql")


def test_definition_errors_name_the_place_and_come_together():
    with pytest.raises(ValueError, match=r"test_sql\.py:\d+: sql step nope: no SQL file tests/sql/nope.sql"):
        mk.sql("tests/sql/nope.sql")
    with pytest.raises(ValueError) as e:
        mk.sql("tests/sql/revenue.sql", name="bad", inputs={"extra": None})
    msg = str(e.value)
    assert "input('orders') isn't in inputs=" in msg
    assert "inputs='extra' isn't read" in msg
    assert "{{ partition }} needs a partitioned output=" in msg


# --- running one ---------------------------------------------------------------


def test_called_directly_it_is_a_query(tmp_path):
    orders = data_version(tmp_path, "o1", {"orders.csv": ORDERS_CSV})
    got = sql_pipelines.revenue(orders=orders, day="2026-10-24")
    assert isinstance(got, mk.SqlFrame)
    assert got.fetchall() == [("eu", 15), ("us", 20)]
    assert got.columns == ["region", "revenue"]


def test_written_as_parquet_with_its_shape(tmp_path):
    orders = data_version(tmp_path, "o1", {"orders.csv": ORDERS_CSV})
    staging = tmp_path / "staging"
    token = mk._output._staging.set(lambda: staging)
    try:
        frame = sql_pipelines.revenue(orders=orders, day="2026-10-25")
    finally:
        mk._output._staging.reset(token)
    from moksha import _codecs

    assert _codecs.write(frame, staging) == {"$frame": "duckdb", "rows": 1, "columns": ["region", "revenue"]}
    assert duckdb.read_parquet(str(staging / "data.parquet")).fetchall() == [("eu", 99)]


def test_parquet_inputs(tmp_path):
    src = tmp_path / "src.parquet"
    duckdb.sql("select 'eu' as region, 30 as revenue union all select 'us', 7").write_parquet(str(src))
    rev = data_version(tmp_path, "r1", {"data.parquet": src.read_bytes()})
    assert sql_pipelines.top_region(revenue=rev, min_revenue=10).fetchall() == [("eu", 30)]
    assert sql_pipelines.top_region(revenue=rev, min_revenue=100).fetchall() == []


def test_inputs_must_be_one_kind_of_file(tmp_path):
    mixed = data_version(tmp_path, "m", {"a.csv": "region,revenue\n", "b.txt": "x"})
    with pytest.raises(mk.NonRetryable, match="has a.csv, b.txt; want only Parquet, only CSV or only JSON"):
        sql_pipelines.top_region(revenue=mixed, min_revenue=0)


def test_reads_nothing_but_its_inputs(tmp_path):
    (tmp_path / "secret.csv").write_text("x\n1\n")
    orders = data_version(tmp_path, "o1", {"orders.csv": ORDERS_CSV})
    q = tmp_path / "sneaky.sql"
    q.write_text(f"select * from {{{{ input('orders') }}}}, read_csv('{tmp_path / 'secret.csv'}')")
    sneaky = mk.sql(str(q), name="sneaky", inputs={"orders": None})
    with pytest.raises(duckdb.PermissionException):
        sneaky(orders=orders)
    for query in ["select * from read_csv('https://example.com/x.csv')", "install httpfs",
                  "set enable_external_access = true"]:
        con = _sql.connect([orders.files()[0]], [])
        with pytest.raises((duckdb.PermissionException, duckdb.InvalidInputException)):
            con.execute(query)


def test_dataset_inputs_are_looked_up_in_the_pipeline():
    orders = mk.DataVersion(id="dv-orders", dataset="sqltest.orders", partition="2026-10-24")
    r = testing.run(sql_pipelines.sql_daily, {"day": "2026-10-24"}, versions={sql_pipelines.ORDERS: orders},
                    steps={"sql_orders": None, "sql_revenue": mk.DataVersion(id="dv-rev"), "sql_top_region": mk.DataVersion(id="dv-top"),
                           "sql_report": {}})
    assert r.status == "completed", r.message
    rev = next(c for c in r.steps if c.name == "sql_revenue")
    assert rev.args == {"orders": mk.DataVersion(id="dv-orders"), "day": "2026-10-24"}


def test_a_missing_dataset_input_fails_the_run():
    r = testing.run(sql_pipelines.sql_daily, {"day": "2026-10-24"}, steps={"sql_orders": None})
    assert r.status == "failed"
    assert "input orders: sqltest.orders has no data version for day=2026-10-24 yet" in r.message


@pytest.fixture(scope="module")
def sql_worker(server, tmp_path_factory):
    proc = start_worker(server, "sql_pipelines", SDK / "tests", tmp_path_factory.mktemp("sql") / "worker.log")
    yield mk.Client(server)
    stop(proc)


def test_sql_steps_through_a_run(sql_worker):
    client = sql_worker
    h = wait(client, client.start_run("sql_daily", {"day": "2026-10-24", "min_revenue": 1}))
    assert h["status"] == "completed", json.dumps(h, indent=1)[:3000]
    r = json.loads(h["resultJson"])
    assert r["report"] == {"rows": [["us", 20]], "files": ["data.parquet"]}
    assert r["revenue"] == {"$frame": "duckdb", "rows": 2, "columns": ["region", "revenue"]}
    assert r["datasets"] == ["sqltest.revenue", "step:sql_top_region"]
    assert r["reused"] == [False, False]

    again = json.loads(wait(client, client.start_run("sql_daily", {"day": "2026-10-24", "min_revenue": 1}))["resultJson"])
    assert again["reused"] == [True, True], "same orders, same SQL: reused"
    assert again["report"] == r["report"]

    other = json.loads(wait(client, client.start_run("sql_daily", {"day": "2026-10-24", "min_revenue": 25}))["resultJson"])
    assert other["reused"] == [True, False], "another argument: only the step that takes it runs"
    assert other["report"]["rows"] == []
