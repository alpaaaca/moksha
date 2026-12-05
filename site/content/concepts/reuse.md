# Reuse

A step marked `reuse=True` doesn't run when an earlier run already did
the same work: the same code, the same inputs, the same arguments. The
data version (or result) it made then stands in, and the run carries on.
This is what makes reruns and backfills cheap: only what changed runs.

```python
@mk.step(reuse=True, output=revenue)
def totals(orders: mk.DataVersion, day: str) -> dict: ...
```

```text
$ moksha replay daily --param day=2026-10-01..2026-10-31
31 runs
  extract   31 ran
  totals    29 reused, 2 ran (an input changed)
31 completed
```

## When a step is reused

Before running a step with `reuse=`, the server computes its
**fingerprint** from:

- the step's name;
- its **code version** (below);
- the **content hash** of every data version passed in as an input;
- its arguments, as canonical JSON;
- its output dataset and partition.

If a committed, readable, valid data version with that fingerprint
exists, the step is reused. If not, or if there is any doubt (the
version expired, was invalidated, can't be read), it runs. moksha never
reuses what it can't read.

Inputs count by **content**, not by version: if an upstream step without
`reuse=` ran again and wrote the same bytes, its downstream steps are
still reused.

The same work in flight runs only once (**single-flight**): if two runs
need the same fingerprint at the same time, the second waits for the
first's result.

## Which steps should say `reuse=True`

Only steps whose result depends on nothing but their code, inputs and
arguments. A step that reads a file, a database, an API or the clock may
get a different answer with the same arguments, so it must run every
time: leave `reuse=` off, or say `reuse=False`.

A common shape: the step that **extracts** from a source runs every time;
the steps that **transform** what it wrote say `reuse=True`, and are
reused whenever the extract came out the same.

| `reuse=` | Meaning |
|---|---|
| not given | Runs in every run. moksha suggests `reuse=True` (the **reuse hint**) when it keeps getting the same result |
| `True` | Reused when code, inputs and arguments match an earlier version |
| `"1h"`, `timedelta(...)` | Reused like `True`, but only results up to that age: for a source that changes, but not often |
| `False` | Never reused, on purpose (it reads something moksha can't see); silences the reuse hint |

Within one run a completed step never runs again, whatever `reuse=` says.

## Code versions

A step is reused only while its **code version** is unchanged. The code
version covers what the step can run:

- its own body, and every function, class and module-level constant of
  your project it reaches, in any module (comments, docstrings and
  formatting don't count);
- the installed versions of the packages that code uses;
- the Python version;
- the files listed in `deps=`.

So changing a helper reruns the steps that call it and no others; bumping
pandas reruns the steps that use pandas; bumping pytest reruns nothing.

It can't see code reached through a computed name
(`importlib.import_module(name)`, `getattr(module, name)`) or data a
module reads at import time. Name such files with `deps=`, relative to the
project root, or pin the version yourself:

```python
@mk.step(reuse=True, deps=["config/rules.yaml"])
@mk.step(reuse=True, version="3")      # bump by hand when the result should change
```

`python -m moksha.worker --versions` prints what each step's version
covers, to find out why a step reran because "its code changed".

## Forcing a rerun

- `moksha replay ... --reuse=none` (or `moksha start --reuse=none`) runs
  every step anyway, for a source that changed in a way moksha can't see.
  Later runs can reuse what it makes.
- `moksha replay ... --dry-run` starts nothing: it says which steps of the
  latest earlier runs would be reused and which would run again.
- `moksha data invalidate <id>` marks bad data so it is never reused
  ([Datasets](datasets.md#invalid-data-and-stale-data)).
