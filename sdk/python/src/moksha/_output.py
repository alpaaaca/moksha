"""Where a step with an output writes its files."""

from __future__ import annotations

import contextvars
import hashlib
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable


@dataclass
class Output:
    """The running step's output: write files under `path`; anything in
    `meta` (a cursor, a watermark) is recorded on the data version and readable
    with ctx.latest_version(...).meta; `stats` likewise."""

    path: Path
    meta: dict[str, Any] = field(default_factory=dict)
    stats: dict[str, Any] = field(default_factory=dict)


_current: contextvars.ContextVar[Output | None] = contextvars.ContextVar("moksha_output", default=None)


# Where the running step attempt's data version is staged, for steps that
# write files themselves before they return (SQL steps); called when needed.
_staging: contextvars.ContextVar[Callable[[], Path] | None] = contextvars.ContextVar("moksha_staging", default=None)


def staging() -> Path | None:
    """The running attempt's staging directory, created; None outside a worker."""
    f = _staging.get()
    if f is None:
        return None
    p = f()
    p.mkdir(parents=True, exist_ok=True)
    return p


# The running step's branch: "" for main.
_branch: contextvars.ContextVar[str] = contextvars.ContextVar("moksha_branch", default="")


def branch() -> str | None:
    """The branch of the run whose step is running (pr-123), or None on main
    and outside a worker. It isn't in the step's fingerprint: a step on a
    branch is reused from main and the other way round, so a step that writes
    outside moksha (a warehouse table, an API) uses this to write somewhere
    else on a branch, or to skip the write."""
    return _branch.get() or None


def output() -> Output:
    """The running step's output. Only inside a step declared with output=."""
    o = _current.get()
    if o is None:
        raise RuntimeError("moksha.output() is only available inside a step declared with output=")
    return o


def local_dir(staging: str) -> Path:
    from ._model import local_path
    return local_path(staging)


def describe(o: Output) -> dict:
    """The StepOutput message for what the step wrote."""
    files = []
    for root, _, names in os.walk(o.path):
        for n in sorted(names):
            p = Path(root, n)
            h = hashlib.sha256()
            with open(p, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            files.append({"path": p.relative_to(o.path).as_posix(), "size": str(p.stat().st_size), "sha256": h.hexdigest()})
    files.sort(key=lambda f: f["path"])
    from ._model import encode
    import json
    out: dict[str, Any] = {"files": files}
    if o.meta:
        out["metaJson"] = json.dumps(encode(o.meta))
    if o.stats:
        out["statsJson"] = json.dumps(encode(o.stats))
    return out
