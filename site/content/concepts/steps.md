# Steps

A **step** is one unit of real work: a query, an API call, a file
written, a model trained. It is a function decorated with `@mk.step`,
called from a pipeline with `ctx.step`, and run on a worker.

```python
import moksha as mk

@mk.step(timeout="10m", retry=3)
def fetch_rates(day: str) -> dict:
    return requests.get(f"https://rates.example/{day}").json()

@mk.pipeline
def daily(ctx, day: str):
    rates = ctx.step(fetch_rates, day)    # waits for the step, returns its result
    ...
```

Everything that touches the world belongs in a step: network, files,
databases, the clock, randomness. Pipeline code only decides what to run
([Determinism](determinism.md)).

## Calling a step

`ctx.step(f, *args, **kwargs)` runs the step with those arguments and
waits for it. It returns:

- what the step returned, for a step without an output;
- a [`DataVersion`](datasets.md#data-versions) for a step with `output=`,
  or one that returns a dataframe. Its `.result` is what the step
  returned.

Call a step only through `ctx`. Calling `fetch_rates(day)` directly in a
pipeline runs it inside the replay, every replay; the linter flags it
(MK006). Outside pipelines, a step is still a plain function, which keeps
it easy to unit-test.

To run several steps at once, use `ctx.step_async` and `ctx.gather`
([Fan-out](fan-out.md)).

## Arguments and results

Arguments and results travel as JSON: numbers, strings, lists, dicts,
`None`, plus `date` and `datetime`, which come back as what they were. A
dataclass is sent as a dict.

**Data versions** passed as arguments are different: they travel as the
step's **inputs**, which records the lineage, and their content hash goes
into the step's fingerprint ([Reuse](reuse.md)). That holds inside lists,
tuples, dicts and dataclasses too: `ctx.step(combine, [a, b])` gives
`combine` both versions back where they were.

Keep results small: an ID, some counts, a path. Data belongs in an
[output](datasets.md).

## Failures, retries and timeouts

A step **fails** when it raises, when it runs longer than its `timeout`,
or when its worker disappears (its heartbeats stop). A failed attempt is
retried by the step's `retry` policy:

```python
@mk.step(retry=3)                                         # 3 retries after the first attempt, 1s apart
@mk.step(retry=mk.Retry(5, backoff="exponential", initial=2, max=60))
@mk.step(timeout=30)                                      # seconds, "10m", "1h30m" or a timedelta
```

Raise `mk.NonRetryable` for a failure that would repeat on every attempt
(bad input, a 404): it fails the step at once.

When the last attempt fails, `ctx.step` raises `mk.StepFailed` in the
pipeline. Catch it to recover, or let it fail the run:

```python
try:
    ctx.step(notify_slack, summary)
except mk.StepFailed as e:
    ctx.step(send_email, summary)   # e.step, e.reason, e.message say what happened
```

Within one run, a step that completed is never run again, whatever
happens to the worker or the server: its result is in the run's history.

## Output and logs

What a step prints (stdout, stderr) and logs (`logging`) is kept with
that attempt. The web UI shows it on the run page's Logs tab, step by step, and
`moksha dev` prints it marked with the run and the step; a failure's
traceback is part of it. A step that was retried keeps each attempt's
output: the Logs tab shows them one after another, each under a heading
that says how it ended, so the traceback of an attempt that was retried
isn't taken for the step's last word.

Capture follows the step's thread, so output from threads it starts, from
subprocesses or from C libraries writing to the file descriptor isn't
captured.

## Queues

Each step goes to a **queue**, `default` unless it says `queue=`. Workers
take work from the queues their pool lists, so a step that needs a GPU or
lots of memory can go to workers that have one:

```python
@mk.step(queue="gpu", timeout="2h")
def train(features: mk.DataVersion) -> dict: ...
```

## Settings for many steps

`timeout`, `retry` and `queue` are often the same across a package. Say
them once with [`mk.defaults`](../reference/python-api.md#mkdefaults), in
the package's `__init__.py`; a step's own settings win:

```python
# shop/__init__.py
import moksha as mk
mk.defaults(timeout="10m", retry=3)
```

The defaults apply to every step in the package and its subpackages; a
module's own `mk.defaults` wins over its package's, setting by setting.
`reuse=` and `output=` are never defaults: each step says them itself.

## Options

| Option | What it does |
|---|---|
| `output=mk.Dataset(...)` | What the step writes becomes a version of this dataset ([Datasets](datasets.md)) |
| `reuse=True` / `"1h"` / `False` | Whether an earlier result can stand in ([Reuse](reuse.md)) |
| `timeout=` | Seconds, `"10m"` or a `timedelta` per attempt |
| `retry=` | An int (retries after the first attempt) or `mk.Retry(...)` |
| `queue=` | The queue its tasks go to |
| `version=` | Pin the step's code version ([Code versions](reuse.md#code-versions)) |
| `deps=[...]` | Files the code reads that its code version should cover |
| `name=` | Its name; default the function's |

See [`mk.step`](../reference/python-api.md#mkstep).
