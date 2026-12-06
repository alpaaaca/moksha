"""SQL steps: a query in a file, run on DuckDB in the worker.

    daily_revenue = mk.sql("sql/daily_revenue.sql", inputs={"orders": datasets.orders},
                           output=datasets.daily_revenue)

    -- sql/daily_revenue.sql
    select region, sum(amount) as revenue
    from {{ input("orders") }}
    where day = {{ partition }}
    group by all

A pipeline calls it like any step, by keyword: ctx.step(daily_revenue,
day=day). An input declared with a dataset is that dataset's latest data
version (of the same partition, when the dataset is partitioned), looked
up when the pipeline calls the step; one declared with None must be
passed (orders=a_data_version). `{{ input("name") }}` reads the input's
files (Parquet, CSV or JSON), `{{ partition }}` is the output's partition
value, and `{{ name }}` is the step's argument `name`, as a SQL literal.

The worker runs the query in an in-process DuckDB that can read only the
input files and write only the attempt's staging directory: no other
files, no URLs, no extensions. A query can read nothing moksha doesn't
know, so SQL steps are reused by default (reuse=True). The result is
written as Parquet (data.parquet) into a data version: of the output
dataset, or of the step's implicit dataset without one.

A SQL step's code version is its SQL file, its deps= files and the DuckDB
version; the input locations substituted into it are in the fingerprint
as input data versions already.
"""

from __future__ import annotations

import datetime as _dt
import functools
import hashlib
import importlib.metadata as md
import inspect
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from . import _codeversion, _model, _output
from ._model import DataVersion, Dataset, NonRetryable, Retry, StepDef, _register, _reuse, _settings

_TAG = re.compile(r"\{\{(.*?)\}\}", re.S)
_INPUT = re.compile(r"""input\(\s*(?:"([^"]+)"|'([^']+)')\s*\)""")
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")

# What reads an input's files, by their suffix.
_READERS = {".parquet": "read_parquet", ".csv": "read_csv", ".json": "read_json", ".jsonl": "read_json",
            ".ndjson": "read_json"}


@dataclass(frozen=True)
class _Part:
    """A piece of a SQL template: text as is, an input, or an argument."""

    text: str = ""
    input: str = ""
    arg: str = ""


def parse(text: str, where: str) -> list[_Part]:
    """A template's parts. Errors name where (the file) and the line, all at once."""
    parts: list[_Part] = []
    errors: list[str] = []
    line = lambda at: text.count("\n", 0, at) + 1  # noqa: E731

    def plain(a: int, b: int) -> None:
        for m in re.finditer(r"\{\{|\}\}", text[a:b]):
            errors.append(f"{where}:{line(a + m.start())}: a stray {m.group()} (a tag is {{{{ ... }}}})")
        parts.append(_Part(text=text[a:b]))

    pos = 0
    for m in _TAG.finditer(text):
        plain(pos, m.start())
        pos = m.end()
        inner = m.group(1).strip()
        if i := _INPUT.fullmatch(inner):
            parts.append(_Part(input=i.group(1) or i.group(2)))
        elif _NAME.fullmatch(inner):
            parts.append(_Part(arg=inner))
        else:
            errors.append(f"{where}:{line(m.start())}: {{{{ {inner} }}}}: want {{{{ input(\"name\") }}}}, "
                          "{{ partition }} or {{ argument }}")
    plain(pos, len(text))
    if errors:
        raise ValueError("\n".join(errors))
    return parts


def literal(v: Any, what: str) -> str:
    """v as a SQL literal."""
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ValueError(f"{what}: {v!r} has no SQL literal")
        return repr(v)
    if isinstance(v, str):
        return "'" + v.replace("'", "''") + "'"
    if isinstance(v, _dt.datetime):
        return ("TIMESTAMPTZ " if v.tzinfo else "TIMESTAMP ") + literal(v.isoformat(sep=" "), what)
    if isinstance(v, _dt.date):
        return "DATE " + literal(v.isoformat(), what)
    raise TypeError(f"{what}: a {type(v).__name__} can't go into SQL; pass a string, number, bool, date or datetime")


def read_expr(name: str, v: DataVersion) -> tuple[str, list[Path]]:
    """What `{{ input(name) }}` becomes for data version v, and the files it reads."""
    if not isinstance(v, DataVersion):
        raise TypeError(f"input {name}: want a data version (a step's output or ctx.latest_version), got "
                        f"{type(v).__name__}")
    files = v.files()
    kinds = {_READERS.get(f.suffix.lower()) for f in files}
    if not files:
        raise NonRetryable(f"input {name}: data version {v.id} has no files")
    if None in kinds or len(kinds) > 1:
        raise NonRetryable(f"input {name}: data version {v.id} has {', '.join(sorted(f.name for f in files))}; "
                           "want only Parquet, only CSV or only JSON files")
    paths = ", ".join(literal(str(f), name) for f in files)
    return f"{kinds.pop()}([{paths}])", files


class SqlFrame:
    """What a SQL step returns: its query on a DuckDB connection. The
    worker writes it as Parquet into the step's data version; called
    directly (in a test), it behaves like the DuckDB relation
    (.fetchall(), .df(), .pl(), .columns)."""

    def __init__(self, con: Any, query: str):
        self.con, self.query = con, query
        self.relation = con.sql(query)
        self.rows: int | None = None

    def __getattr__(self, name: str) -> Any:
        return getattr(self.relation, name)

    def write(self, file: Path) -> None:
        [(n,)] = self.con.execute(f"COPY ({self.query}) TO {literal(str(file), 'output')} (FORMAT parquet)").fetchall()
        self.rows = n


def connect(read: list[Path], write: list[Path], setup: Callable[[Any], None] | None = None) -> Any:
    """An in-memory DuckDB that may read the files in read's directories
    and write in write's, and nothing else, locked so a query can't change
    that. setup(con), if given, runs before the lock (dbt models: in-memory
    databases and views over their inputs)."""
    try:
        import duckdb
    except ImportError:
        raise NonRetryable("SQL steps need DuckDB on the worker: pip install duckdb") from None
    dirs: set[str] = set()
    for p in [f.parent for f in read] + write:
        for d in (p, p.resolve()):  # /tmp and /private/tmp: DuckDB compares the names
            dirs.add(str(d).rstrip("/") + "/")
    con = duckdb.connect(":memory:")
    con.execute("SET allowed_directories = ?", [sorted(dirs)])
    con.execute("SET enable_external_access = false")
    con.execute("SET autoinstall_known_extensions = false")
    con.execute("SET autoload_known_extensions = false")
    if setup is not None:
        setup(con)
    con.execute("SET lock_configuration = true")
    return con


class SqlStepDef(StepDef):
    """A step defined by mk.sql: its code version comes from its SQL."""

    sql_path: str = ""
    sql_text: str = ""
    root: Path | None = None
    sql_inputs: dict[str, Dataset] = {}  # inputs declared with a dataset: ctx.step looks them up

    @functools.cached_property
    def _computed_version(self) -> str:
        return "sql-" + hashlib.sha256(json.dumps(self.parts(), sort_keys=True).encode()).hexdigest()[:12]

    def parts(self) -> dict:
        return {
            "engine": "duckdb",
            "duckdb": _duckdb_version(),
            "sql": {self.sql_path: _codeversion._hash(self.sql_text)},
            "files": _deps(self.root, self.deps, self.name),
        }


def _duckdb_version() -> str:
    try:
        return md.version("duckdb")
    except md.PackageNotFoundError:
        return "not installed"


def _deps(root: Path, deps: tuple[str, ...], name: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for d in deps:
        p = root / d
        if p.is_file():
            out[d] = _codeversion._hash(p.read_bytes())
        elif p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and "__pycache__" not in f.parts:
                    out[f.relative_to(root).as_posix()] = _codeversion._hash(f.read_bytes())
        else:
            raise ValueError(f"step {name}: deps {d!r}: no such file or directory under {root}")
    return out


def sql(path: str, *, inputs: dict[str, Dataset | None] | None = None, output: Dataset | None = None,
        name: str | None = None, reuse: bool | str | _dt.timedelta | None = True,
        deps: tuple[str, ...] | list[str] = (), timeout: float | str | _dt.timedelta | None = None,
        retry: Retry | int | None = None, queue: str | None = None) -> Callable:
    """A step that runs the SQL query in path (relative to the project
    root, the directory of the nearest pyproject.toml) on DuckDB.

    inputs names what `{{ input("name") }}` reads: a dataset (its latest
    data version, of the same partition when it is partitioned) or None
    (the pipeline passes a data version). output is the dataset the result
    goes to; without one, the step's implicit dataset. The step is reused
    when its SQL, deps= files and inputs didn't change (reuse=True unless
    given); timeout, retry and queue are as for @mk.step. Returns the step,
    which pipelines call by keyword: ctx.step(daily_revenue, day=day)."""
    caller = sys._getframe(1)
    module = caller.f_globals.get("__name__", "")
    site = f"{caller.f_code.co_filename}:{caller.f_lineno}"
    root = _codeversion.project_root(caller.f_code.co_filename)
    step_name = name or Path(path).stem
    who = f"{site}: sql step {step_name}"
    file = root / path
    if not file.is_file():
        raise ValueError(f"{who}: no SQL file {path} under {root}")
    text = file.read_text()
    parts = parse(text, path)
    inputs = dict(inputs or {})

    errors: list[str] = []
    used = {p.input for p in parts if p.input}
    for n in sorted(used - inputs.keys()):
        errors.append(f"{path}: input({n!r}) isn't in inputs=; add it there with its dataset (or None)")
    for n in sorted(inputs.keys() - used):
        errors.append(f"{who}: inputs={n!r} isn't read; the SQL has no {{{{ input({n!r}) }}}}")
    for n, ds in inputs.items():
        if not _NAME.fullmatch(n):
            errors.append(f"{who}: input name {n!r} must be a Python identifier")
        if ds is not None and not isinstance(ds, Dataset):
            errors.append(f"{who}: inputs[{n!r}] must be a moksha.Dataset or None, got {type(ds).__name__}")
    args = [p.arg for p in parts if p.arg]
    if "partition" in args and (output is None or not output.partition):
        errors.append(f"{path}: {{{{ partition }}}} needs a partitioned output=")
    for a in args:
        if a in inputs:
            errors.append(f"{path}: {{{{ {a} }}}} is an input; write {{{{ input({a!r}) }}}}")
    if errors:
        raise ValueError("\n".join(dict.fromkeys(errors)))

    # The step's arguments: inputs first, then the partitions and arguments
    # the SQL uses, all keyword-only.
    params = list(inputs)
    for a in [output.partition if output and output.partition else None,
              *(ds.partition for ds in inputs.values() if ds is not None and ds.partition),
              *(a for a in args if a != "partition")]:
        if a and a not in params:
            params.append(a)
    signature = inspect.Signature([
        inspect.Parameter(p, inspect.Parameter.KEYWORD_ONLY, annotation=DataVersion if p in inputs else Any)
        for p in params])
    partition_arg = output.partition if output and output.partition else None

    def run(**kwargs: Any) -> SqlFrame:
        reads: list[Path] = []
        out: list[str] = []
        for p in parts:
            if p.input:
                expr, files = read_expr(p.input, kwargs[p.input])
                reads.extend(files)
                out.append(expr)
            elif p.arg:
                key = partition_arg if p.arg == "partition" else p.arg
                out.append(literal(kwargs[key], f"{path}: {{{{ {p.arg} }}}}"))
            else:
                out.append(p.text)
        query = "".join(out).strip().rstrip(";")
        staging = _output.staging()
        return SqlFrame(connect(reads, [staging] if staging else []), query)

    run.__signature__ = signature
    run.__annotations__ = {p: DataVersion for p in inputs}  # the worker passes data versions as they are
    run.__name__ = step_name
    run.__qualname__ = f"sql:{path}"
    run.__module__ = module
    run.__doc__ = f"The SQL step {path}."

    d = SqlStepDef(name=step_name, fn=run, memo=_reuse(reuse), output=output, version=None, deps=tuple(deps),
                   given=_settings(f"sql step {step_name}", timeout=timeout, retry=retry, queue=queue))
    d.sql_path, d.sql_text, d.root = path, text, root
    d.sql_inputs = {n: ds for n, ds in inputs.items() if ds is not None}
    _register(_model.STEPS, d)
    run.__moksha_step__ = d
    return run

