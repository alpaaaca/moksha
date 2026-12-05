"""Lint for SQL steps: the SQL files that mk.sql calls name, read without
importing anything.

    MK008  the SQL file or its template: missing, a bad {{ tag }}, an input
           it reads that inputs= doesn't name, or one it names and never reads
    MK009  a table that isn't an input (a hidden input: moksha can't see it
           change), or something other than one SELECT query
    MK010  a file or URL read directly (read_csv('...'), FROM 'x.parquet')
    MK011  now(), random() and the like in a step that is reused: write
           reuse=False on it

MK008 needs nothing; MK009–MK011 parse the query with DuckDB, and are
skipped (with a note) where DuckDB isn't installed. Silence a line of SQL
with `-- noqa: MK009` (or a bare `-- noqa`).
"""

from __future__ import annotations

import ast
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from . import _codeversion, _sql

SQL_CALLS = {"moksha.sql", "moksha._sql.sql"}
NOQA = re.compile(r"--\s*noqa(?::\s*(?P<codes>[A-Z0-9, ]+))?", re.IGNORECASE)

# Table functions that read files or URLs (DuckDB's, and its extensions').
FILE_READERS = {"read_csv", "read_csv_auto", "read_json", "read_json_auto", "read_json_objects", "read_ndjson",
                "read_ndjson_auto", "read_ndjson_objects", "read_json_objects_auto", "read_parquet", "parquet_scan",
                "parquet_metadata", "parquet_schema", "parquet_file_metadata", "parquet_kv_metadata", "read_text",
                "read_blob", "glob", "sniff_csv", "read_xlsx", "st_read", "iceberg_scan", "iceberg_metadata",
                "iceberg_snapshots", "delta_scan", "sqlite_scan", "postgres_scan", "mysql_scan", "read_avro"}
# Functions whose result differs between runs with the same inputs.
NONDETERMINISTIC = {"now", "current_timestamp", "current_date", "current_time", "today", "get_current_time",
                    "get_current_timestamp", "transaction_timestamp", "localtime", "localtimestamp", "random",
                    "uuid", "gen_random_uuid", "uuidv4", "uuidv7", "setseed", "current_localtime",
                    "current_localtimestamp"}
FILE_SUFFIXES = (".csv", ".tsv", ".parquet", ".json", ".jsonl", ".ndjson", ".xlsx", ".txt", ".gz", ".zst", ".avro",
                 ".db", ".duckdb", ".sqlite")


@dataclass(frozen=True)
class SqlCall:
    """An mk.sql(...) call as the source says it."""

    line: int
    col: int
    name: str
    path: str  # as written: relative to the project root
    inputs: set[str] | None  # None: inputs= isn't a literal dict with string keys
    reused: bool  # not reuse=False


def calls(tree: ast.Module, qualified: Callable[[ast.expr], str | None]) -> list[SqlCall]:
    """The mk.sql calls with a literal path in a module."""
    out = []
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and qualified(node.func) in SQL_CALLS):
            continue
        kw = {k.arg: k.value for k in node.keywords if k.arg}
        path = node.args[0] if node.args else kw.get("path")
        if not (isinstance(path, ast.Constant) and isinstance(path.value, str)):
            continue
        inputs: set[str] | None = set()
        if "inputs" in kw:
            d = kw["inputs"]
            if isinstance(d, ast.Dict) and all(isinstance(k, ast.Constant) and isinstance(k.value, str) for k in d.keys):
                inputs = {k.value for k in d.keys}
            else:
                inputs = None
        name = kw.get("name")
        name = name.value if isinstance(name, ast.Constant) and isinstance(name.value, str) else Path(path.value).stem
        reuse = kw.get("reuse")
        reused = not (isinstance(reuse, ast.Constant) and reuse.value is False)
        out.append(SqlCall(node.lineno, node.col_offset, name, path.value, inputs, reused))
    return out


@dataclass(frozen=True)
class Problem:
    """A problem in a SQL file (sql=True: line and col in it) or at the call."""

    line: int
    col: int
    code: str
    message: str
    sql: bool


def check(call: SqlCall, py_file: Path | None) -> tuple[Path | None, list[Problem], bool]:
    """The SQL file a call names (None if missing), its problems, and
    whether the query was parsed (False without DuckDB)."""
    root = _codeversion.project_root(str(py_file) if py_file else "")
    file = root / call.path
    at = lambda code, msg: Problem(call.line, call.col, code, f"sql step {call.name}: {msg}", sql=False)  # noqa: E731
    if not file.is_file():
        return None, [at("MK008", f"no SQL file {call.path} under {root}")], True
    text = file.read_text()
    try:
        parts = _sql.parse(text, call.path)
    except ValueError as e:
        out = []
        for msg in str(e).splitlines():
            m = re.match(r".*?:(\d+): (.*)", msg)
            out.append(Problem(int(m.group(1)) if m else 1, 0, "MK008", m.group(2) if m else msg, sql=True))
        return file, out, True
    out: list[Problem] = []
    used = {p.input for p in parts if p.input}
    if call.inputs is not None:
        for n in sorted(used - call.inputs):
            out.append(at("MK008", f"the SQL reads input({n!r}), which inputs= doesn't name"))
        for n in sorted(call.inputs - used):
            out.append(at("MK008", f"inputs= names {n!r}, which the SQL never reads"))
    try:
        out += query_problems(text, parts, call.reused)
    except NoDuckDB:
        return file, out, False
    return file, out, True


class NoDuckDB(Exception):
    """DuckDB isn't installed, so queries aren't parsed."""


def placeholder(name: str) -> str:
    return f"__mk_input_{name}"


def query_problems(text: str, parts: list[_sql._Part], reused: bool) -> list[Problem]:
    """MK009–MK011 for one query, parsed by DuckDB. Raises NoDuckDB."""
    try:
        import duckdb
    except ImportError:
        raise NoDuckDB() from None
    # The query with each tag replaced, and where each rendered piece came from.
    rendered: list[str] = []
    spans: list[tuple[int, int, bool]] = []  # (rendered start, original start, is text)
    at = pos = 0
    for p in parts:
        piece = p.text if not (p.input or p.arg) else placeholder(p.input) if p.input else "NULL"
        spans.append((at, pos, not (p.input or p.arg)))
        rendered.append(piece)
        at += len(piece)
        if p.input or p.arg:
            pos = text.index("}}", pos) + 2
        else:
            pos += len(piece)  # where the next tag starts
    query = "".join(rendered)

    def where(offset: int) -> tuple[int, int]:
        span = max((s for s in spans if s[0] <= offset), default=(0, 0, True))
        o = span[1] + (offset - span[0] if span[2] else 0)
        o = min(o, len(text))
        return text.count("\n", 0, o) + 1, o - (text.rfind("\n", 0, o) + 1)

    con = duckdb.connect(":memory:")
    tree = json.loads(con.execute("select json_serialize_sql(?)", [query]).fetchone()[0])
    if tree.get("error"):
        msg = tree.get("error_message", "can't be parsed")
        if tree.get("error_type") == "not implemented":
            return [Problem(1, 0, "MK009", "a SQL step is one SELECT query (no other statements)", sql=True)]
        line, col = where(int(tree.get("position") or 0))
        return [Problem(line, col, "MK009", f"DuckDB can't parse it: {msg}", sql=True)]
    if len(tree.get("statements", [])) != 1:
        return [Problem(1, 0, "MK009", "a SQL step is one SELECT query, not several statements", sql=True)]

    ctes: set[str] = set()
    nodes: list[dict] = []

    def walk(n: Any) -> None:
        if isinstance(n, dict):
            for e in (n.get("cte_map") or {}).get("map", []):
                ctes.add(e["key"].lower())
            if n.get("type") in ("BASE_TABLE", "TABLE_FUNCTION") or n.get("class") == "FUNCTION":
                nodes.append(n)
            for v in n.values():
                walk(v)
        elif isinstance(n, list):
            for v in n:
                walk(v)

    walk(tree)
    out: list[Problem] = []
    for n in nodes:
        loc = n.get("query_location")
        line, col = where(loc) if isinstance(loc, int) and loc < len(query) else (1, 0)
        if n.get("type") == "BASE_TABLE":
            name = n.get("table_name", "")
            full = ".".join(x for x in (n.get("catalog_name"), n.get("schema_name"), name) if x)
            if name.startswith("__mk_input_") or (not n.get("schema_name") and name.lower() in ctes):
                continue
            if "/" in name or "://" in name or name.lower().endswith(FILE_SUFFIXES):
                out.append(Problem(line, col, "MK010", f"reads the file {name!r} directly; make it an input "
                                   "(a data version a step wrote)", sql=True))
            else:
                out.append(Problem(line, col, "MK009", f"reads the table {full}, which isn't an input: moksha can't "
                                   "see it change; make it an input or give the step reuse=False", sql=True))
        elif n.get("type") == "TABLE_FUNCTION":
            fn = ((n.get("function") or {}).get("function_name") or "").lower()
            if fn in FILE_READERS:
                out.append(Problem(line, col, "MK010", f"{fn}(...) reads files or URLs directly; read inputs "
                                   "with {{ input(\"name\") }}", sql=True))
        elif reused:
            fn = (n.get("function_name") or "").lower()
            if fn in NONDETERMINISTIC:
                out.append(Problem(line, col, "MK011", f"{fn}() gives another result each run, but the step is "
                                   "reused (reuse=True is the default for SQL steps); write reuse=False", sql=True))
    return out


def silenced(p: Problem, lines: list[str]) -> bool:
    m = NOQA.search(lines[p.line - 1]) if 0 < p.line <= len(lines) else None
    if m is None:
        return False
    codes = m.group("codes")
    return codes is None or p.code in {c.strip().upper() for c in codes.split(",")}
