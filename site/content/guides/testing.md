# Testing pipelines

Three tools, from fastest to most thorough: the linter, scripted runs in
unit tests, and replays of recorded runs before a deploy.

## Lint pipeline code

```bash
python -m moksha.lint                  # the modules in pyproject.toml
python -m moksha.lint shop/pipelines.py
```

It reads the source of your pipelines and flags what would break a
replay: the clock, randomness, I/O, set iteration, bare `except:`, steps
called directly; and in [SQL steps](../concepts/sql.md), tables and files
that aren't inputs ([the rules](../concepts/determinism.md#guards-and-the-linter)).
`# noqa: MK004` silences one line. It exits 1 if it finds anything, so
it fits in CI.

## Scripted runs: `testing.run`

`moksha.testing.run` plays the server in memory. It replays your pipeline
and answers each `ctx` call from a script, so a test runs in milliseconds
with no server, no worker and no data:

```python
from moksha import testing
from shop.pipelines import daily


def test_gate_waits_for_approval():
    r = testing.run(daily, {"day": "2026-10-24"},
                    steps={"check_quality": {"failed": True}, "log_approval": None, "publish": 42},
                    signals={"approve": {"by": "ana"}})
    assert (r.status, r.result) == ("completed", 42)
    assert [c.name for c in r.steps] == ["check_quality", "log_approval", "publish"]
```

```python
testing.run(pipeline, params, *, steps=None, run_steps=False, signals=None,
            versions=None, children=None, now=..., run_id="test-run", branch=None)
```

| Argument | Scripts |
|---|---|
| `steps` | Step name → its result, a function called with the step's arguments, or an exception (the step fails) |
| `run_steps=True` | Call the real step functions for steps not in `steps` (steps without outputs) |
| `signals` | Signal name → payload, or a list of payloads (one per wait). A wait with a timeout and nothing left times out |
| `versions` | Dataset (or its name) → what `ctx.latest_version` returns; default `None` |
| `children` | Pipeline name → what `ctx.run` of it returns: a result, a function of its inputs, or an exception |
| `now` | The clock's start; sleeps move it, and only they do |
| `branch` | The [branch](../concepts/branches.md) the run is on: `ctx.branch`, and `mk.branch()` in steps it calls; default main |

It returns a `testing.Run`:

| Field | Meaning |
|---|---|
| `status` | `completed`, `failed` or `continued` |
| `result` | What the pipeline returned |
| `reason`, `message` | Why it failed: the exception's type and message |
| `params` | For `continued`: the next run's inputs |
| `steps` | The steps it called, in order, each with `name` and `args` |
| `children` | The runs it started: `(pipeline, inputs)` |

It also **fails the test if the pipeline isn't deterministic**: each round
replays the whole function, as the server would, and any disagreement is
an error.

Step functions are plain functions: test their logic directly, apart from
the pipeline.

## Replay recorded runs before a deploy

Before deploying changed pipeline code, replay what the server recorded
against it:

```bash
python -m moksha.testing --replay-recent 50 --server http://moksha:7070
python -m moksha.testing --replay 01JF8Z... --replay 01JF90...
python -m moksha.testing --replay-recent 200 --pipeline daily
```

Any recorded run the new code contradicts would become stuck after the
deploy. Each is reported with the call sites, and the command exits 1. If
one is reported, put the change behind a
[version marker](../concepts/versioning.md).
