"""moksha lint on SQL steps: MK008–MK011, in the SQL files mk.sql names."""

import importlib.util
import sys
import textwrap
from pathlib import Path

import pytest

from moksha import lint
from moksha.lint import lint_source, main

APP = '''
import moksha as mk
from moksha import sql

ORDERS = mk.Dataset("raw.orders", partition="day")

{calls}
'''


def project(tmp_path: Path, calls: str, **sql: str) -> Path:
    """A project: pyproject.toml, app.py with calls, and sql/<name>.sql files."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / "pyproject.toml").write_text("[project]\nname = 'p'\n")
    (tmp_path / "sql").mkdir()
    for name, text in sql.items():
        (tmp_path / "sql" / f"{name}.sql").write_text(textwrap.dedent(text).lstrip())
    app = tmp_path / "app.py"
    app.write_text(APP.format(calls=textwrap.dedent(calls)))
    return app


def found(app: Path) -> list[tuple[str, int, str]]:
    """(file name, line, code) of each finding."""
    return [(Path(f.path).name, f.line, f.code) for f in lint_source(app.read_text(), "app.py", app)]


def messages(app: Path) -> list[str]:
    return [str(f) for f in lint_source(app.read_text(), "app.py", app)]


# --- MK008: the file and its template: no DuckDB needed ---------------------


def test_template_and_inputs(tmp_path):
    app = project(tmp_path, '''
        a = mk.sql("sql/missing.sql")
        b = mk.sql("sql/bad.sql", inputs={"orders": ORDERS})
        c = mk.sql("sql/q.sql", inputs={"orders": ORDERS, "extra": None})
        d = sql("sql/q.sql", name="d", inputs=SOME_DICT)
        ''', bad='select * from {{ input("orders") }}\nwhere x = {{ 1 + 1 }}\n',
        q='select * from {{ input("orders") }} join {{ input("customers") }} using (id)\n')
    assert found(app) == [
        ("app.py", 8, "MK008"),   # no such file
        ("app.py", 10, "MK008"),  # input('customers') isn't in inputs=
        ("app.py", 10, "MK008"),  # inputs= names 'extra', never read
        ("bad.sql", 2, "MK008"),  # {{ 1 + 1 }}
    ]
    msg = "\n".join(messages(app))
    assert "sql step missing: no SQL file sql/missing.sql" in msg
    assert "sql step q: the SQL reads input('customers'), which inputs= doesn't name" in msg
    assert "sql step q: inputs= names 'extra', which the SQL never reads" in msg
    assert "{{ 1 + 1 }}: want" in msg


# --- MK009–MK011: the query, parsed by DuckDB ---------------------------------


needs_duckdb = pytest.mark.skipif(importlib.util.find_spec("duckdb") is None, reason="needs duckdb")


@needs_duckdb
def test_a_clean_query(tmp_path):
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS}, output=ORDERS)', q='''
        with eu as (select * from {{ input("orders") }} where region = 'eu'),
             days as (select * from range(3))
        select region, sum(amount) as revenue, {{ partition }} as day
        from eu, days
        where amount > {{ min_amount }} and x in (select y from eu)
        group by all
        ''')
    assert found(app) == []


@needs_duckdb
def test_hidden_tables_and_files(tmp_path):
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS})', q='''
        select *
        from {{ input("orders") }} o
        join raw.customers c using (id)
        join read_csv('s3://bucket/fx.csv') f using (currency)
        where o.id in (select id from 'blocked.parquet')
        ''')
    assert found(app) == [("q.sql", 3, "MK009"), ("q.sql", 4, "MK010"), ("q.sql", 5, "MK010")]
    msg = "\n".join(messages(app))
    assert "reads the table raw.customers, which isn't an input" in msg
    assert "read_csv(...) reads files or URLs directly" in msg
    assert "reads the file 'blocked.parquet' directly" in msg


@needs_duckdb
def test_positions_point_into_the_original_sql(tmp_path):
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS})',
                  q='select * from {{ input("orders") }} join secret using (id)\n')
    [f] = lint_source(app.read_text(), "app.py", app)
    assert (f.line, f.col + 1) == (1, len('select * from {{ input("orders") }} join ') + 1)
    assert f.path.endswith("sql/q.sql")


@needs_duckdb
def test_nondeterminism_in_a_reused_step(tmp_path):
    q = 'select *, now() as at, random() as r from {{ input("orders") }}\n'
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS})', q=q)
    assert found(app) == [("q.sql", 1, "MK011"), ("q.sql", 1, "MK011")]
    assert "write reuse=False" in messages(app)[0]
    app = project(tmp_path / "b", 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS}, reuse=False)', q=q)
    assert found(app) == []


@needs_duckdb
@pytest.mark.parametrize("q, says", [
    ("select 1; select 2\n", "one SELECT query"),
    ("attach 'other.db'\n", "one SELECT query"),
    ("select 1\nfrom\nwhere\n", "DuckDB can't parse it"),
])
def test_one_select(tmp_path, q, says):
    app = project(tmp_path, 'q = mk.sql("sql/q.sql")', q=q)
    [f] = lint_source(app.read_text(), "app.py", app)
    assert f.code == "MK009" and says in f.message


@needs_duckdb
def test_noqa_in_sql(tmp_path):
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS})', q='''
        select * from {{ input("orders") }}
        join ref.countries using (country)  -- noqa: MK009  (a table that never changes)
        join other using (id)               -- noqa: MK010  (the wrong code: still found)
        ''')
    assert found(app) == [("q.sql", 3, "MK009")]


def test_without_duckdb_only_the_template_is_checked(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "duckdb", None)
    monkeypatch.setattr(lint, "NOTES", set())
    app = project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS, "extra": None})',
                  q='select now() from {{ input("orders") }} join hidden using (id)\n')
    assert found(app) == [("app.py", 7, "MK008")]
    assert any("DuckDB isn't installed" in n for n in lint.NOTES)


@needs_duckdb
def test_command_line(tmp_path, monkeypatch, capsys):
    project(tmp_path, 'q = mk.sql("sql/q.sql", inputs={"orders": ORDERS})',
            q='select * from {{ input("orders") }} join hidden using (id)\n')
    monkeypatch.chdir(tmp_path)
    assert main(["app.py"]) == 1
    out = capsys.readouterr().out
    assert out.startswith("sql/q.sql:1:") and "MK009" in out
