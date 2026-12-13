"""A pipeline's steps before it runs, read from its code.

Pipeline code decides its steps as it runs, but which steps it can call,
and which step's result goes into which, is mostly in the code itself:

    @mk.pipeline
    def daily(ctx, day):
        orders = ctx.step(extract, day)
        rates = ctx.step(fetch_rates, day)
        return ctx.step(build, orders, rates)      # build after extract and fetch_rates

plan(daily) reads the function's syntax tree (it runs nothing) for
ctx.step, ctx.step_async and mk.sql steps, and ctx.run / ctx.start_run of
other pipelines, resolving what each call names in the function's own
globals and closure. A step comes after the steps whose results reach its
arguments (through variables, lists, comprehensions, gather), and after
the steps that write a dataset it reads by name (a SQL step's dataset
inputs, ctx.latest_version). A step that reads no step's data comes after
the call before it that the code waits for (ctx.step, ctx.run, gather),
the order it runs in. Helper functions the pipeline passes ctx to are read
too. A loop or a branch shows its steps once; a step named by a
value the code computes isn't shown. It is a picture for people (the web
UI draws it before a run), never what the run does: when unsure, it
leaves a step or an edge out rather than failing.
"""

from __future__ import annotations

import ast
import builtins
import inspect
import textwrap
from typing import Any, Callable

from . import _model

_STEP_CALLS = {"step", "step_async"}
_RUN_CALLS = {"run", "start_run"}
_MAX_DEPTH = 4  # helpers that call helpers


def plan(fn: Callable) -> list[dict]:
    """The steps pipeline function fn calls, in the order the code first
    calls them: [{"name", "dataset", "after": [names], "kind"}], kind
    "run" for another pipeline's run. [] when its code can't be read."""
    try:
        p = _Planner()
        p.function(fn, None, 0)
        return p.result()
    except Exception:  # noqa: BLE001 - a picture; never break a worker over it
        return []


Deps = frozenset  # what a value depends on: node names, and ("dataset", name) until resolved


class _Planner:
    def __init__(self) -> None:
        self.nodes: dict[str, dict] = {}  # name → node, in the order first seen
        self.after: dict[str, set] = {}
        self.seen: dict[Any, set] = {}  # functions read → what they return (read once; no recursion)
        self.last: set = set()  # what the latest call the code waits for waited on

    # --- the result ------------------------------------------------------

    def node(self, name: str, kind: str, dataset: str, deps: set, waits: bool) -> None:
        if name not in self.nodes:
            if not deps:
                deps = set(self.last)  # nothing it reads: after what the code waited for before it
            self.nodes[name] = {"name": name, **({"dataset": dataset} if dataset else {}),
                                **({"kind": kind} if kind else {})}
            self.after[name] = set()
        elif self.nodes[name].get("kind", "") != kind:
            return  # a step and a pipeline of one name: keep the first
        self.after[name] |= deps
        if waits:
            self.last = {name}

    def result(self) -> list[dict]:
        writers: dict[str, list[str]] = {}
        for n in self.nodes.values():
            if n.get("dataset"):
                writers.setdefault(n["dataset"], []).append(n["name"])
        out = []
        for name, n in self.nodes.items():
            after: set[str] = set()
            for d in self.after[name]:
                after |= set(writers.get(d[1], [])) if isinstance(d, tuple) else {d}
            after.discard(name)
            after &= self.nodes.keys()
            out.append({**n, **({"after": sorted(after)} if after else {})})
        return out

    # --- reading a function ----------------------------------------------

    def function(self, fn: Callable, bound: dict[str, set] | None, depth: int) -> set:
        """Read fn's body; returns what its return values depend on. bound:
        its parameters' dependencies (a helper's), None for the pipeline."""
        fn = inspect.unwrap(fn)
        code = getattr(fn, "__code__", None)
        if code is None or depth > _MAX_DEPTH:
            return set()
        if code in self.seen:
            return set(self.seen[code])
        self.seen[code] = set()
        tree = ast.parse(textwrap.dedent(inspect.getsource(fn)))
        node = next(n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)))
        params = [a.arg for a in node.args.posonlyargs + node.args.args + node.args.kwonlyargs]
        scope = _Scope(self, fn, depth)
        if bound is None:
            scope.ctx = params[0] if params else "ctx"
        else:
            scope.vars.update(bound)
            scope.ctx = next((p for p, d in bound.items() if d is _CTX), "")
            for p in [p for p, d in bound.items() if d is _CTX]:
                scope.vars[p] = set()
        scope.body(node.body)
        self.seen[code] = scope.returned
        return set(scope.returned)


_CTX: set = set()  # a parameter that is the pipeline's ctx (identity, not value)


class _Scope:
    """One function's variables, read top to bottom."""

    def __init__(self, planner: _Planner, fn: Callable, depth: int):
        self.p, self.fn, self.depth = planner, fn, depth
        self.vars: dict[str, set] = {}
        self.ctx = "ctx"
        self.returned: set = set()
        # What a name means in the function: its closure, its module, builtins.
        self.names = {**vars(builtins), **getattr(fn, "__globals__", {})}
        try:
            self.names.update(inspect.getclosurevars(fn).nonlocals)
        except (TypeError, ValueError):
            pass

    # --- statements ------------------------------------------------------

    def body(self, stmts: list[ast.stmt]) -> None:
        for s in stmts:
            self.stmt(s)

    def stmt(self, s: ast.stmt) -> None:
        if isinstance(s, (ast.Assign, ast.AnnAssign)):
            deps = self.expr(s.value) if s.value is not None else set()
            for t in (s.targets if isinstance(s, ast.Assign) else [s.target]):
                self.bind(t, deps)
        elif isinstance(s, ast.AugAssign):
            deps = self.expr(s.value)
            if isinstance(s.target, ast.Name):
                self.vars[s.target.id] = self.vars.get(s.target.id, set()) | deps
        elif isinstance(s, (ast.For, ast.AsyncFor)):
            self.bind(s.target, self.expr(s.iter))
            self.body(s.body)
            self.body(s.body)  # again: what a later iteration reads from an earlier one
            self.body(s.orelse)
        elif isinstance(s, ast.Return):
            if s.value is not None:
                self.returned |= self.expr(s.value)
        elif isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Import, ast.ImportFrom)):
            return
        else:
            for field in ("test", "subject", "exc", "msg"):
                if isinstance(getattr(s, field, None), ast.expr):
                    self.expr(getattr(s, field))
            for item in getattr(s, "items", []):
                deps = self.expr(item.context_expr)
                if item.optional_vars is not None:
                    self.bind(item.optional_vars, deps)
            if isinstance(s, ast.Expr):
                self.expr(s.value)
            for field in ("body", "orelse", "finalbody"):
                self.body(getattr(s, field, []) or [])
            for h in getattr(s, "handlers", []):
                self.body(h.body)
            for c in getattr(s, "cases", []):
                self.body(c.body)

    def bind(self, target: ast.expr, deps: set) -> None:
        if isinstance(target, ast.Name):
            self.vars[target.id] = set(deps)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for t in target.elts:
                self.bind(t, deps)
        elif isinstance(target, ast.Starred):
            self.bind(target.value, deps)
        # attributes and subscripts: x.y = ..., x[i] = ... add to x
        elif isinstance(target, (ast.Attribute, ast.Subscript)):
            base = target.value
            while isinstance(base, (ast.Attribute, ast.Subscript)):
                base = base.value
            if isinstance(base, ast.Name):
                self.vars[base.id] = self.vars.get(base.id, set()) | deps

    # --- expressions: what a value depends on ----------------------------

    def expr(self, e: ast.expr | None) -> set:
        if e is None:
            return set()
        if isinstance(e, ast.Name):
            return set(self.vars.get(e.id, set()))
        if isinstance(e, ast.Call):
            return self.call(e)
        if isinstance(e, (ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)):
            for g in e.generators:
                self.bind(g.target, self.expr(g.iter))
                for cond in g.ifs:
                    self.expr(cond)
            if isinstance(e, ast.DictComp):
                return self.expr(e.key) | self.expr(e.value)
            return self.expr(e.elt)
        if isinstance(e, ast.Lambda):
            return set()
        if isinstance(e, ast.NamedExpr):
            deps = self.expr(e.value)
            self.bind(e.target, deps)
            return deps
        out: set = set()
        for child in ast.iter_child_nodes(e):
            if isinstance(child, ast.expr):
                out |= self.expr(child)
            elif isinstance(child, ast.keyword):
                out |= self.expr(child.value)
        return out

    def args(self, c: ast.Call, skip: int = 0) -> set:
        out: set = set()
        for a in c.args[skip:]:
            out |= self.expr(a)
        for k in c.keywords:
            out |= self.expr(k.value)
        return out

    def call(self, c: ast.Call) -> set:
        f = c.func
        if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == self.ctx and self.ctx:
            what = f.attr
            if what in _STEP_CALLS and c.args:
                return self.step(c)
            if what in _RUN_CALLS and c.args:
                return self.run(c)
            if what == "gather":
                deps = self.args(c)
                self.p.last = {d for d in deps if isinstance(d, str)} or self.p.last
                return deps
            if what == "latest_version" and c.args:
                self.args(c, 1)
                ds = self.resolve(c.args[0])
                name = ds.name if isinstance(ds, _model.Dataset) else ds if isinstance(ds, str) else None
                return {("dataset", name)} if name else set()
            return self.args(c)
        deps = self.args(c)
        if not isinstance(f, ast.Name | ast.Attribute):
            return deps | self.expr(f)
        if isinstance(f, ast.Attribute):
            deps |= self.expr(f.value)
        # A helper the pipeline passes ctx to: read it, its parameters bound.
        passes_ctx = any(isinstance(a, ast.Name) and a.id == self.ctx for a in c.args) or any(
            isinstance(k.value, ast.Name) and k.value.id == self.ctx for k in c.keywords)
        if passes_ctx and self.ctx:
            target = self.resolve(f)
            if inspect.isfunction(target) and not target.__module__.startswith("moksha"):
                return deps | self.helper(target, c)
        return deps

    def helper(self, target: Callable, c: ast.Call) -> set:
        try:
            sig = inspect.signature(target)
            names = list(sig.parameters)
        except (TypeError, ValueError):
            return set()
        bound: dict[str, set] = {}
        for i, a in enumerate(c.args):
            if i < len(names):
                bound[names[i]] = _CTX if isinstance(a, ast.Name) and a.id == self.ctx else self.expr(a)
        for k in c.keywords:
            if k.arg:
                bound[k.arg] = _CTX if isinstance(k.value, ast.Name) and k.value.id == self.ctx else self.expr(k.value)
        return self.p.function(target, bound, self.depth + 1)

    def step(self, c: ast.Call) -> set:
        deps = self.args(c, 1)
        target = self.resolve(c.args[0])
        d = None
        if isinstance(target, str):
            d = _model.STEPS.get(target)
        elif target is not None:
            d = getattr(target, "__moksha_step__", None)
        if d is None:
            return deps
        passed = {k.arg for k in c.keywords}
        for name, ds in (getattr(d, "sql_inputs", None) or {}).items():
            if name not in passed:
                deps = deps | {("dataset", ds.name)}
        self.p.node(d.name, "", d.output.name if d.output is not None else "", deps, c.func.attr == "step")
        return {d.name}

    def run(self, c: ast.Call) -> set:
        deps = self.args(c, 1)
        target = self.resolve(c.args[0])
        if isinstance(target, str):
            name = target
        else:
            d = getattr(target, "__moksha_pipeline__", None)
            if d is None:
                return deps
            name = d.name
        self.p.node(name, "run", "", deps, c.func.attr == "run")
        return {name}

    def resolve(self, e: ast.expr) -> Any:
        """What an expression names, without running anything but attribute
        lookups on what the module defines; None if it isn't that simple."""
        if isinstance(e, ast.Constant) and isinstance(e.value, str):
            return e.value
        if isinstance(e, ast.Name):
            if e.id in self.vars:
                return None  # a local: computed as it runs
            return self.names.get(e.id)
        if isinstance(e, ast.Attribute):
            base = self.resolve(e.value)
            if base is None:
                return None
            try:
                return inspect.getattr_static(base, e.attr)
            except AttributeError:
                return getattr(base, e.attr, None) if inspect.ismodule(base) else None
        return None
