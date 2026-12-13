"""dbt projects as moksha steps: a step per model, run on DuckDB in the worker.

    import moksha as mk
    from shop.datasets import orders

    shop = mk.dbt.project("dbt/", sources={"raw.orders": orders})

    @mk.pipeline(schedule="0 3 * * *")
    def nightly(ctx, interval):
        ctx.run(shop.build, select="tag:daily")

dbt compiles the project (`dbt compile`, when the definition is loaded and
the manifest is older than the project's files); moksha runs each model's
compiled SQL as a step of its own, on the same locked-down DuckDB as
mk.sql. So a model is reused when neither its compiled SQL nor what it
reads changed, and a change to one model runs that model and what
depends on it, nothing else.

- Models (view, table, incremental, external: all the same here) and
  seeds are steps with an output: a data version of the dataset
  `<project>.<model>`, as Parquet. Ephemeral models are inlined by dbt.
- A model's inputs are the data versions of the models and seeds it
  refers to, and of its sources, each mapped to a moksha dataset
  (sources=). Inside the step they are views with the names the
  compiled SQL uses.
- A model's tests are a step after it (`<project>.<model>:tests`); a
  failed test (severity error) fails the build before anything
  downstream of it runs.
- `build` is a pipeline: the selected models in dbt's order, each layer
  at once. A model it doesn't build is read from its dataset's latest
  data version (on a branch: the branch's, else main's).

Incremental models build in full (is_incremental() is false), so they are
reused like the rest. Not supported: Python models, snapshots, hooks
(ignored), vars at run time and partitioned sources.
"""

from __future__ import annotations

import contextlib
import datetime as _dt
import functools
import hashlib
import importlib.util
import inspect
import json
import os
import subprocess
import sys
import warnings
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from . import _codeversion, _model, _output
from ._model import DataVersion, Dataset, NonRetryable, PipelineDef, Retry, StepDef, _register, _reuse, _settings
from ._sql import SqlFrame, _duckdb_version, connect, literal, read_expr

__all__ = ["Project", "project"]

# Directories and files of a dbt project that aren't its source: what
# dbt writes, packages it installs, databases.
_NOT_SOURCE_DIRS = {"target", "logs", "dbt_packages", "dbt_modules", ".git", ".venv", "__pycache__"}
_NOT_SOURCE_SUFFIXES = {".duckdb", ".wal", ".db"}


@dataclass
class _Node:
    uid: str
    kind: str  # "model", "seed", "source", "test"
    key: str  # its name among inputs: a model's or seed's name, a source's "source.table"
    relation: tuple[str, str, str] | None  # database, schema, identifier
    sql: str = ""
    parents: list[str] = field(default_factory=list)  # what it reads, ephemeral models resolved
    tags: tuple[str, ...] = ()
    path: str = ""  # original_file_path
    checksum: str = ""
    column_types: dict[str, str] = field(default_factory=dict)  # seeds
    severity: str = "error"  # tests
    anchor: str = ""  # tests: the model or seed whose tests they are


class Project:
    """A dbt project: build (a pipeline), its steps by model name, the
    datasets they write."""

    def __init__(self, name: str, root: Path, nodes: dict[str, _Node], sources: dict[str, Dataset],
                 max_parallel: int | None):
        self.name, self._root, self._nodes, self._sources = name, root, nodes, sources
        self._max_parallel = max_parallel
        self._order = _topological(nodes)
        self.steps: dict[str, Callable] = {}  # model or seed name → its step
        self.datasets: dict[str, Dataset] = {}  # model or seed name → its dataset
        self.tests: dict[str, Callable] = {}  # model or seed name → its tests' step
        self.build: Callable = None  # type: ignore[assignment]

    def _buildable(self) -> list[str]:
        return [u for u in self._order if self._nodes[u].kind in ("model", "seed")]

    # --- selection -------------------------------------------------------

    def select(self, select: str = "", exclude: str = "") -> list[str]:
        """The models and seeds select picks, minus exclude's, in build
        order. dbt's syntax, in part: names, tag:x, path:dir, + before (and
        what it reads) or after (and what reads it); a space is "or", a
        comma "and"."""
        every = set(self._buildable())
        picked = self._match(select, every) if select.strip() else every
        if exclude.strip():
            picked -= self._match(exclude, every)
        return [u for u in self._order if u in picked]

    def _match(self, expr: str, every: set[str]) -> set[str]:
        out: set[str] = set()
        errors: list[str] = []
        for term in expr.split():
            got: set[str] | None = None
            for atom in term.split(","):
                s = self._atom(atom, every, errors)
                got = s if got is None else got & s
            out |= got or set()
        if errors:
            raise ValueError(f"dbt project {self.name}: " + "; ".join(errors))
        return out

    def _atom(self, atom: str, every: set[str], errors: list[str]) -> set[str]:
        up, down = atom.startswith("+"), atom.endswith("+")
        a = atom.strip("+")
        if a.startswith("tag:"):
            base = {u for u in every if a[4:] in self._nodes[u].tags}
        elif a.startswith("path:"):
            p = a[5:].rstrip("/")
            base = {u for u in every if self._nodes[u].path == p or self._nodes[u].path.startswith(p + "/")}
        elif a in ("*", ""):
            base = set(every)
        else:
            base = {u for u in every if self._nodes[u].key == a}
            if not base:
                errors.append(f"select {atom!r}: no model or seed {a!r}")
        out = set(base)
        if up:
            out |= self._closure(base, lambda u: self._nodes[u].parents) & every
        if down:
            children: dict[str, list[str]] = {}
            for u in every:
                for p in self._nodes[u].parents:
                    children.setdefault(p, []).append(u)
            out |= self._closure(base, lambda u: children.get(u, []))
        return out

    @staticmethod
    def _closure(start: set[str], nxt: Callable[[str], list[str]]) -> set[str]:
        seen, todo = set(), list(start)
        while todo:
            for n in nxt(todo.pop()):
                if n not in seen:
                    seen.add(n)
                    todo.append(n)
        return seen

    # --- the build pipeline ----------------------------------------------

    def _run_build(self, ctx: Any, select: str, exclude: str) -> dict:
        picked = self.select(select, exclude)
        chosen = set(picked)
        nodes = self._nodes

        # What the selection reads and doesn't build: sources, and models
        # and seeds it leaves out, as their datasets' latest data versions.
        outside = sorted({p for u in picked for p in nodes[u].parents if p not in chosen})
        available: dict[str, DataVersion] = {}
        missing: list[str] = []
        for p in outside:
            n = nodes[p]
            ds = self._sources[n.key] if n.kind == "source" else self.datasets[n.key]
            v = ctx.latest_version(ds)
            if v is None:
                missing.append(f"{n.kind} {n.key} ({ds.name})" + ("" if n.kind == "source" else ": select it too"))
            available[p] = v
        if missing:
            raise LookupError(f"dbt project {self.name}: nothing to read yet for " + ", ".join(missing))

        depth: dict[str, int] = {}
        for u in picked:
            depth[u] = 1 + max((depth[p] for p in nodes[u].parents if p in chosen), default=-1)
        layers: list[list[str]] = [[] for _ in range(max(depth.values(), default=-1) + 1)]
        for u in picked:
            layers[depth[u]].append(u)

        anchors = {n.anchor for n in nodes.values() if n.kind == "test"}
        tested: set[str] = set()
        for layer in layers:
            handles = [ctx.step_async(self.steps[nodes[u].key], inputs=self._inputs(u, available)) for u in layer]
            for u, v in zip(layer, ctx.gather(handles, max_parallel=self._max_parallel)):
                available[u] = v
            # Tests of what is built, once all they read is there: before
            # the next layer, so a failure stops what depends on it.
            ready = [a for a in picked if a in anchors and a not in tested and a in available
                     and all(p in available for p in self._test_parents(a))]
            if ready:
                tested.update(ready)
                ctx.gather([ctx.step_async(self.tests[nodes[a].key], inputs=self._inputs_of(self._test_parents(a), available))
                            for a in ready], max_parallel=self._max_parallel)
        return {"versions": {nodes[u].key: available[u].id for u in picked},
                "reused": [nodes[u].key for u in picked if available[u].reused],
                "tested": [nodes[a].key for a in picked if a in tested]}

    def _inputs(self, uid: str, available: dict[str, DataVersion]) -> dict[str, DataVersion]:
        return self._inputs_of(self._nodes[uid].parents, available)

    def _inputs_of(self, parents: list[str], available: dict[str, DataVersion]) -> dict[str, DataVersion]:
        return {self._nodes[p].key: available[p] for p in parents}

    def _test_parents(self, anchor: str) -> list[str]:
        out: list[str] = []
        for n in self._nodes.values():
            if n.kind == "test" and n.anchor == anchor:
                out += [p for p in n.parents if p not in out]
        return sorted(out, key=self._order.index)

    def _planned(self) -> list[dict]:
        """Every step a build of everything runs, in order, with the steps
        whose data each reads (sources are datasets, not steps)."""
        out: list[dict] = []
        anchors = {n.anchor for n in self._nodes.values() if n.kind == "test"}
        for u in self._buildable():
            n = self._nodes[u]
            after = sorted(f"{self.name}.{self._nodes[p].key}" for p in n.parents if self._nodes[p].kind != "source")
            out.append({"name": f"{self.name}.{n.key}", "dataset": self.datasets[n.key].name, "kind": "dbt",
                        **({"after": after} if after else {})})
        for u in self._buildable():
            if u in anchors:
                after = sorted(f"{self.name}.{self._nodes[p].key}" for p in self._test_parents(u)
                               if self._nodes[p].kind != "source")
                out.append({"name": f"{self.name}.{self._nodes[u].key}:tests", "kind": "dbt",
                            **({"after": after} if after else {})})
        return out

    def __repr__(self) -> str:
        return f"<dbt project {self.name}: {len(self.steps)} models and seeds>"


# --- steps -------------------------------------------------------------------


class DbtStepDef(StepDef):
    """A model's, seed's or tests' step: its code version is what dbt
    compiled (or the seed's file), not Python code."""

    dbt_parts: dict = {}

    @functools.cached_property
    def _computed_version(self) -> str:
        return "dbt-" + hashlib.sha256(json.dumps(self.parts(), sort_keys=True).encode()).hexdigest()[:12]

    def parts(self) -> dict:
        return {"engine": "duckdb", "duckdb": _duckdb_version(), "dbt": self.dbt_parts}


class DbtPipelineDef(PipelineDef):
    """The build pipeline: its code is moksha's, so its version is the
    project's graph (what each model reads, tags, paths, tests)."""

    graph: dict = {}
    steps: list[dict] = []

    @functools.cached_property
    def _computed_version(self) -> str:
        return "dbt-" + hashlib.sha256(json.dumps(self.graph, sort_keys=True).encode()).hexdigest()[:12]

    def planned(self) -> list[dict]:
        return self.steps


def _views(nodes: dict[str, _Node], parents: list[str], inputs: dict[str, DataVersion],
           who: str) -> tuple[list[Path], Callable[[Any], None]]:
    """The files the inputs read, and the setup that makes each a view with
    the name the compiled SQL uses."""
    want = {nodes[p].key: nodes[p] for p in parents}
    if set(inputs) != set(want):
        raise TypeError(f"{who}: want inputs {sorted(want)}, got {sorted(inputs)}")
    reads: list[Path] = []
    views: list[tuple[tuple[str, str, str], str]] = []
    for key, n in sorted(want.items()):
        expr, files = read_expr(key, inputs[key])
        reads += files
        views.append((n.relation, expr))

    def setup(con: Any) -> None:
        dbs = {r[0] for r, _ in views}
        have = {row[0] for row in con.execute("SELECT database_name FROM duckdb_databases()").fetchall()}
        for db in sorted(dbs - have):
            con.execute(f"ATTACH ':memory:' AS {_q(db)}")
        for (db, schema, ident), expr in views:
            con.execute(f"CREATE SCHEMA IF NOT EXISTS {_q(db)}.{_q(schema)}")
            con.execute(f"CREATE VIEW {_q(db)}.{_q(schema)}.{_q(ident)} AS SELECT * FROM {expr}")

    return reads, setup


def _q(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _clean(sql: str) -> str:
    return sql.strip().rstrip(";").strip()


def _model_fn(nodes: dict[str, _Node], n: _Node, root: Path) -> Callable:
    who = f"dbt {n.kind} {n.key}"

    if n.kind == "seed":
        def run(inputs: dict[str, DataVersion] | None = None) -> SqlFrame:
            f = root / n.path
            opts = "header = true"
            if n.column_types:
                types = ", ".join(f"{literal(c, who)}: {literal(t, who)}" for c, t in sorted(n.column_types.items()))
                opts += f", types = {{{types}}}"
            staging = _output.staging()
            return SqlFrame(connect([f], [staging] if staging else []),
                            f"SELECT * FROM read_csv([{literal(str(f), who)}], {opts})")
    else:
        def run(inputs: dict[str, DataVersion] | None = None) -> SqlFrame:
            reads, setup = _views(nodes, n.parents, inputs or {}, who)
            staging = _output.staging()
            return SqlFrame(connect(reads, [staging] if staging else [], setup), _clean(n.sql))
    return run


def _tests_fn(nodes: dict[str, _Node], tests: list[_Node], parents: list[str], who: str) -> Callable:
    def run(inputs: dict[str, DataVersion] | None = None) -> dict:
        reads, setup = _views(nodes, parents, inputs or {}, who)
        con = connect(reads, [], setup)
        failed, warned = [], {}
        for t in tests:
            [(count,)] = con.execute(f"SELECT count(*) FROM ({_clean(t.sql)}) AS failures").fetchall()
            if count:
                if t.severity == "warn":
                    warned[t.key] = count
                    print(f"warning: test {t.key}: {count} failing row{'s' if count != 1 else ''}")
                else:
                    failed.append(f"{t.key} ({count} failing row{'s' if count != 1 else ''})")
        if failed:
            raise NonRetryable(f"{len(failed)} of {len(tests)} test{'s' if len(tests) != 1 else ''} failed: "
                               + ", ".join(failed))
        return {"passed": len(tests) - len(warned), "warned": warned}
    return run


def _step(fn: Callable, name: str, module: str, qualname: str, doc: str) -> Callable:
    fn.__signature__ = inspect.Signature([inspect.Parameter(  # type: ignore[attr-defined]
        "inputs", inspect.Parameter.KEYWORD_ONLY, default=None, annotation=dict)])
    fn.__annotations__ = {"inputs": dict}  # data versions in it stay handles
    fn.__name__, fn.__qualname__, fn.__module__, fn.__doc__ = name, qualname, module, doc
    return fn


# --- the manifest ------------------------------------------------------------


def _newest_source(project_dir: Path) -> float:
    newest = 0.0
    for dirpath, dirnames, filenames in os.walk(project_dir):
        dirnames[:] = [d for d in dirnames if d not in _NOT_SOURCE_DIRS and not d.startswith(".")]
        for f in filenames:
            if Path(f).suffix in _NOT_SOURCE_SUFFIXES or f.startswith("."):
                continue
            with contextlib.suppress(OSError):
                newest = max(newest, os.stat(os.path.join(dirpath, f)).st_mtime)
    return newest


def _compiled(manifest: Path) -> bool:
    """Whether manifest is from dbt compile (parse leaves models' SQL uncompiled)."""
    try:
        m = json.loads(manifest.read_text())
    except (OSError, ValueError):
        return False
    models = [n for n in m.get("nodes", {}).values() if n.get("resource_type") == "model"]
    return all(n.get("compiled_code") is not None for n in models if n.get("config", {}).get("materialized") != "ephemeral")


def _fresh(project_dir: Path, manifest: Path) -> bool:
    return manifest.is_file() and manifest.stat().st_mtime >= _newest_source(project_dir) and _compiled(manifest)


def _have_dbt() -> bool:
    try:
        return importlib.util.find_spec("dbt.cli.main") is not None
    except ModuleNotFoundError:
        return False


def _compile(project_dir: Path, who: str, compile: bool | str, target: str | None,
             profiles_dir: Path | None) -> dict:
    """The project's compiled manifest, compiling it first when it is
    older than the project (compile="auto") or always (True)."""
    manifest = project_dir / "target" / "manifest.json"
    if compile is False or (compile == "auto" and _fresh(project_dir, manifest)):
        pass
    elif not _have_dbt():
        if not manifest.is_file():
            raise ValueError(f"{who}: no {manifest} and dbt isn't installed here to make it; run `dbt compile` "
                             "(pip install dbt-duckdb), or ship target/manifest.json with the code")
        if compile is True or not _compiled(manifest):
            raise ValueError(f"{who}: {manifest} isn't compiled and dbt isn't installed here; run `dbt compile`")
        warnings.warn(f"{who}: {manifest} is older than the project and dbt isn't installed here to compile it",
                      stacklevel=3)
    else:
        (project_dir / "target").mkdir(exist_ok=True)
        with open(project_dir / "target" / ".moksha-compile.lock", "w") as lock:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX)  # one compile at a time; workers start together
            if compile is True or not _fresh(project_dir, manifest):
                cmd = [sys.executable, "-c", "from dbt.cli.main import cli; cli()", "compile",
                       "--project-dir", str(project_dir)]
                pdir = profiles_dir or (project_dir if (project_dir / "profiles.yml").is_file() else None)
                if pdir is not None:
                    cmd += ["--profiles-dir", str(pdir)]
                if target:
                    cmd += ["--target", target]
                p = subprocess.run(cmd, cwd=project_dir, capture_output=True, text=True)
                if p.returncode != 0:
                    tail = "\n".join((p.stdout + p.stderr).strip().splitlines()[-30:])
                    raise ValueError(f"{who}: dbt compile failed:\n{tail}")
    if not manifest.is_file():
        raise ValueError(f"{who}: no {manifest} after dbt compile")
    return json.loads(manifest.read_text())


def _nodes(m: dict, who: str, errors: list[str]) -> dict[str, _Node]:
    raw = m.get("nodes", {})
    out: dict[str, _Node] = {}

    def resolve(uid: str, seen: tuple[str, ...] = ()) -> list[str]:
        if uid in m.get("sources", {}):
            return [uid]
        n = raw.get(uid)
        if n is None:
            errors.append(f"{who}: {uid} isn't in the manifest")
            return []
        kind = n.get("resource_type")
        if kind == "model" and n.get("config", {}).get("materialized") == "ephemeral":
            if uid in seen:
                return []
            return [p for d in n.get("depends_on", {}).get("nodes", []) for p in resolve(d, seen + (uid,))]
        if kind in ("model", "seed"):
            return [uid]
        errors.append(f"{who}: {uid}: a {kind} can't be read by a model here (models, seeds and sources can)")
        return []

    def parents(n: dict) -> list[str]:
        got: list[str] = []
        for d in n.get("depends_on", {}).get("nodes", []):
            got += [p for p in resolve(d) if p not in got]
        return got

    def relation(n: dict, ident: str) -> tuple[str, str, str]:
        return (n.get("database") or "memory", n.get("schema") or "main", ident)

    for uid, n in sorted(raw.items()):
        kind = n.get("resource_type")
        cfg = n.get("config", {})
        if cfg.get("enabled") is False:
            continue
        if kind == "model":
            if n.get("language", "sql") != "sql":
                errors.append(f"{who}: model {n['name']} ({n.get('original_file_path')}): only SQL models run here")
                continue
            if cfg.get("materialized") == "ephemeral":
                continue
            out[uid] = _Node(uid, "model", n["name"], relation(n, n.get("alias") or n["name"]),
                             sql=n.get("compiled_code") or "", parents=parents(n), tags=tuple(n.get("tags", ())),
                             path=n.get("original_file_path", ""))
        elif kind == "seed":
            out[uid] = _Node(uid, "seed", n["name"], relation(n, n.get("alias") or n["name"]),
                             tags=tuple(n.get("tags", ())), path=n.get("original_file_path", ""),
                             checksum=n.get("checksum", {}).get("checksum", ""),
                             column_types=dict(cfg.get("column_types") or {}))
    for uid, s in sorted(m.get("sources", {}).items()):
        out[uid] = _Node(uid, "source", f"{s['source_name']}.{s['name']}",
                         relation(s, s.get("identifier") or s["name"]))
    for uid, n in sorted(raw.items()):
        if n.get("resource_type") != "test" or n.get("config", {}).get("enabled") is False:
            continue
        ps = parents(n)
        attached = n.get("attached_node")
        anchor = resolve(attached)[0] if attached and resolve(attached) else ""
        if anchor and out.get(anchor) and out[anchor].kind == "source":
            anchor = ""
        out[uid] = _Node(uid, "test", n["name"], None, sql=n.get("compiled_code") or "", parents=ps,
                         severity=str(n.get("config", {}).get("severity", "error")).lower(), anchor=anchor)
    return out


def _topological(nodes: dict[str, _Node]) -> list[str]:
    """Models, seeds and sources, each after what it reads; ties by name."""
    order: list[str] = []
    done: set[str] = set()

    def visit(u: str, path: tuple[str, ...]) -> None:
        if u in done or u in path:
            return
        for p in sorted(nodes[u].parents):
            if p in nodes:
                visit(p, path + (u,))
        done.add(u)
        order.append(u)

    for u in sorted(nodes, key=lambda u: (nodes[u].kind != "source", nodes[u].key)):
        if nodes[u].kind != "test":
            visit(u, ())
    return order


# --- defining a project ------------------------------------------------------


def project(path: str, *, sources: dict[str, Dataset | str] | None = None, name: str | None = None,
            target: str | None = None, profiles_dir: str | None = None, compile: bool | str = "auto",
            reuse: bool | str | _dt.timedelta | None = True, max_parallel: int | None = None,
            timeout: float | str | _dt.timedelta | None = None, retry: Retry | int | None = None,
            queue: str | None = None) -> Project:
    """The dbt project in path (relative to the project root, the directory
    of the nearest pyproject.toml) as moksha steps: one per model and seed,
    one for each model's tests, and a pipeline, build, that runs them.

    sources maps each dbt source the models read ("source_name.table") to
    a moksha dataset (unpartitioned), whose latest data version the build
    reads. name is the prefix of the pipeline's, steps' and datasets' names
    (default: the dbt project's name). compile: "auto" runs `dbt compile`
    when target/manifest.json is older than the project (needs dbt here;
    without it, the manifest shipped with the code is used), True always,
    False never. target and profiles_dir are dbt's (default: profiles.yml
    in the project, else ~/.dbt). reuse, timeout, retry and queue apply to
    every step, as for @mk.step; max_parallel caps how many of a layer's
    steps run at once."""
    caller = sys._getframe(1)
    module = caller.f_globals.get("__name__", "")
    site = f"{caller.f_code.co_filename}:{caller.f_lineno}"
    root = _codeversion.project_root(caller.f_code.co_filename)
    who = f"{site}: dbt project {path}"
    project_dir = (root / path).resolve()
    if not (project_dir / "dbt_project.yml").is_file():
        raise ValueError(f"{who}: no dbt_project.yml in {project_dir}")
    if compile not in (True, False, "auto"):
        raise ValueError(f"{who}: compile= wants True, False or \"auto\", got {compile!r}")
    m = _compile(project_dir, who, compile, target, Path(profiles_dir).resolve() if profiles_dir else None)
    if m.get("metadata", {}).get("adapter_type") not in (None, "duckdb"):
        raise ValueError(f"{who}: the project's adapter is {m['metadata']['adapter_type']}; moksha runs dbt models "
                         "on DuckDB (dbt-duckdb) for now")
    prefix = name or m.get("metadata", {}).get("project_name") or project_dir.name

    errors: list[str] = []
    nodes = _nodes(m, who, errors)
    mapped: dict[str, Dataset] = {}
    keys = {n.key for n in nodes.values() if n.kind == "source"}
    for k, ds in (sources or {}).items():
        if isinstance(ds, str):
            ds = Dataset(ds)
        if k not in keys:
            errors.append(f"{who}: sources={k!r}: the project has no source {k!r}"
                          + (f" (it has {', '.join(sorted(keys))})" if keys else ""))
        elif not isinstance(ds, Dataset):
            errors.append(f"{who}: sources[{k!r}] must be a moksha.Dataset or its name, got {type(ds).__name__}")
        elif ds.partition:
            errors.append(f"{who}: sources[{k!r}]: {ds.name} is partitioned by {ds.partition}; a dbt source reads "
                          "an unpartitioned dataset")
        else:
            mapped[k] = ds
    read = {p for n in nodes.values() if n.kind in ("model", "test") for p in n.parents}
    for uid in sorted(read):
        n = nodes.get(uid)
        if n and n.kind == "source" and n.key not in mapped:
            errors.append(f"{who}: source {n.key} isn't mapped to a dataset; add sources={{{n.key!r}: <a moksha.Dataset>}}")
    if errors:
        raise ValueError("\n".join(dict.fromkeys(errors)))
    order = _topological(nodes)
    for n in nodes.values():  # singular tests: those of the last model they read
        if n.kind == "test" and not n.anchor:
            built = [p for p in n.parents if p in nodes and nodes[p].kind != "source"]
            n.anchor = max(built, key=order.index) if built else ""

    proj = Project(prefix, project_dir, nodes, mapped, max_parallel)
    settings = _settings(f"dbt project {prefix}", timeout=timeout, retry=retry, queue=queue)
    memo = _reuse(reuse)
    for uid in proj._buildable():
        n = nodes[uid]
        step_name = f"{prefix}.{n.key}"
        fn = _step(_model_fn(nodes, n, project_dir), step_name, module, f"dbt:{uid}",
                   f"The dbt {n.kind} {n.key} ({n.path}).")
        out = Dataset(step_name)
        d = DbtStepDef(name=step_name, fn=fn, memo=memo, output=out, version=None, deps=(), given=dict(settings))
        d.dbt_parts = ({"seed": n.path, "checksum": n.checksum, "column_types": n.column_types} if n.kind == "seed" else
                       {"model": uid, "sql": _codeversion._hash(_clean(n.sql)),
                        "reads": {nodes[p].key: list(nodes[p].relation) for p in n.parents}})
        _register(_model.STEPS, d)
        fn.__moksha_step__ = d
        proj.steps[n.key], proj.datasets[n.key] = fn, out

    for anchor in sorted({n.anchor for n in nodes.values() if n.kind == "test" and n.anchor}):
        tests = sorted((n for n in nodes.values() if n.kind == "test" and n.anchor == anchor), key=lambda t: t.key)
        parents = proj._test_parents(anchor)
        step_name = f"{prefix}.{nodes[anchor].key}:tests"
        fn = _step(_tests_fn(nodes, tests, parents, f"dbt tests of {nodes[anchor].key}"), step_name, module,
                   f"dbt:{anchor}:tests", f"The dbt tests of {nodes[anchor].key}.")
        d = DbtStepDef(name=step_name, fn=fn, memo=memo, output=None, version=None, deps=(), given=dict(settings))
        d.dbt_parts = {"tests": {t.uid: [_codeversion._hash(_clean(t.sql)), t.severity] for t in tests},
                       "reads": {nodes[p].key: list(nodes[p].relation) for p in parents}}
        _register(_model.STEPS, d)
        fn.__moksha_step__ = d
        proj.tests[nodes[anchor].key] = fn

    def build(ctx: Any, select: str = "", exclude: str = "") -> dict:
        return proj._run_build(ctx, select, exclude)

    build.__name__, build.__qualname__, build.__module__ = prefix, f"dbt:{prefix}", module
    build.__doc__ = f"Build the dbt project {prefix} ({path}): the models select picks, minus exclude's."
    pd = DbtPipelineDef(name=prefix, fn=build, queue=queue, max_parallel=None,
                        title=f"dbt: {prefix}", description=f"The models of the dbt project in {path}, a step each.")
    pd.graph = {"format": 1, "sources": {k: ds.name for k, ds in sorted(mapped.items())},
                "nodes": {u: {"kind": n.kind, "key": n.key, "parents": n.parents, "tags": list(n.tags), "path": n.path,
                              "anchor": n.anchor} for u, n in sorted(nodes.items())}}
    pd.steps = proj._planned()
    _register(_model.PIPELINES, pd)
    build.__moksha_pipeline__ = pd
    proj.build = build
    return proj
