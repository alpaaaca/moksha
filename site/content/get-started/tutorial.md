# Tutorial: your first pipeline

This tutorial builds a small project from nothing: a pipeline that reads
a day's orders, totals them per region and writes a report. On the way it
shows the ideas moksha is built on: steps, data versions, reuse and
schedules. You need `moksha` on your `PATH` and the Python SDK installed
([Quick start](quick-start.md#install)).

## 1. The project

A moksha project is a Python package plus a project file. Make this
layout:

```text
shop/
├── moksha.yaml          # the project file
├── pyproject.toml       # lists the modules that define pipelines
├── orders.csv           # our "source system"
└── shop/
    ├── __init__.py
    └── pipelines.py
```

```yaml
# moksha.yaml
apiVersion: moksha.dev/v1alpha1
kind: Project
name: shop
pools:
  - name: default
    min: 1
    max: 2
```

```toml
# pyproject.toml
[project]
name = "shop"
version = "0.1.0"
requires-python = ">=3.12"

[tool.moksha]
modules = ["shop.pipelines"]
```

```text
# orders.csv
day,order_id,region,amount
2026-10-01,1,eu,12.50
2026-10-01,2,eu,7.00
2026-10-01,3,apac,30.00
2026-10-02,4,eu,9.90
2026-10-02,5,apac,14.00
```

`pools` says how many workers run this project's code: here at least one,
two while work waits. `[tool.moksha] modules` is what a worker imports.

## 2. A step and a pipeline

```python
# shop/pipelines.py
import csv
from pathlib import Path

import moksha as mk

SOURCE = Path(__file__).resolve().parent.parent / "orders.csv"


@mk.step
def count_orders(day: str) -> int:
    with SOURCE.open() as f:
        return sum(1 for r in csv.DictReader(f) if r["day"] == day)


@mk.pipeline
def daily(ctx, day: str):
    n = ctx.step(count_orders, day)
    return {"orders": n}
```

- `@mk.step` makes `count_orders` a **step**: a unit of work a worker
  runs, retried on failure. Its arguments and result are JSON.
- `@mk.pipeline` makes `daily` a **pipeline**. It gets `ctx` first, then
  its inputs. It never does work itself: it calls steps through
  `ctx.step(...)`.

Start the server in the project's directory. It deploys the project to
itself and starts its workers, and deploys again whenever you save a
file:

```bash
moksha dev
```

In another terminal, start a run and wait for it:

```bash
moksha start daily --param day=2026-10-01 --wait
```

The web UI at <http://127.0.0.1:7070/> shows the run, its steps and what
they printed.

## 3. Outputs: data versions

Results are fine for small values. Data goes into **datasets**: a step
with `output=` writes files, and when it succeeds they become a new,
never-changing **data version** of that dataset.

```python
orders = mk.Dataset("raw.orders", partition="day")
revenue = mk.Dataset("mart.revenue", partition="day")


@mk.step(output=orders)
def extract(day: str) -> dict:
    out = mk.output()                       # where this attempt writes
    with SOURCE.open() as f:
        rows = [r for r in csv.DictReader(f) if r["day"] == day]
    with (out.path / "orders.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["order_id", "region", "amount"], extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    return {"rows": len(rows)}


@mk.step(reuse=True, output=revenue)
def totals(orders: mk.DataVersion, day: str) -> dict:
    by_region: dict[str, float] = {}
    with orders.path("orders.csv").open() as f:
        for r in csv.DictReader(f):
            by_region[r["region"]] = by_region.get(r["region"], 0) + float(r["amount"])
    with (mk.output().path / "revenue.csv").open("w") as f:
        f.writelines(f"{k},{v:.2f}\n" for k, v in sorted(by_region.items()))
    return by_region


@mk.pipeline
def daily(ctx, day: str):
    o = ctx.step(extract, day)              # a DataVersion of raw.orders
    return ctx.step(totals, o, day).result  # what totals returned
```

- `partition="day"` keeps one line of versions per value of the step's
  `day` argument: `raw.orders` for `2026-10-01`, for `2026-10-02`, and so
  on.
- `ctx.step` on a step with an output returns a `DataVersion`, a handle
  to the saved data, never the data itself. Passing it to the next step
  records the lineage: `totals` was built from that version of
  `raw.orders`.
- Inside `totals`, `orders.path("orders.csv")` is a local file to read.

## 4. Reuse

Run three days, then the same three again:

```bash
moksha replay daily --param day=2026-10-01..2026-10-03
moksha replay daily --param day=2026-10-01..2026-10-03
```

The second time:

```text
3 runs
  extract   3 ran
  totals    3 reused
3 completed
```

`extract` has no `reuse=`, so it runs every time: it reads a file moksha
can't see, and the file may have changed. It wrote the same bytes, so its
new versions have the same content hash as before. `totals` says
`reuse=True`, and its code, its input's content and its arguments are all
unchanged, so it doesn't run: the version it made last time stands in.

Now change `totals` (round to whole numbers, say), save, and replay again.
`moksha dev` deploys the new code; `totals` runs again for all three days,
because its **code version** changed. Change a line in `orders.csv` for
one day and only that day's `totals` runs.

## 5. A schedule

To run every night for the day before:

```python
@mk.pipeline(schedule=mk.Schedule("0 3 * * *", interval="daily"))
def nightly(ctx, interval: mk.Interval):
    day = interval.start.date().isoformat()   # yesterday, UTC
    return ctx.run(daily, day=day)
```

Add `nightly` next to `daily`. The server starts it at 03:00 UTC with the
interval it covers; `ctx.run` runs `daily` for that day as a run of its
own. `moksha schedules` lists it with its next run.

## 6. A test

Pipelines can be tested without a server: `moksha.testing.run` plays the
server in memory and answers each step from a script.

```python
# tests/test_daily.py
from moksha import testing
from shop.pipelines import daily


def test_daily_returns_totals():
    r = testing.run(daily, {"day": "2026-10-01"},
                    steps={"extract": {"rows": 3}, "totals": {"eu": 19.5, "apac": 30.0}})
    assert r.status == "completed"
    assert r.result == {"eu": 19.5, "apac": 30.0}
    assert [c.name for c in r.steps] == ["extract", "totals"]
```


## Where next

- [Pipelines and runs](../concepts/pipelines.md) and
  [Determinism](../concepts/determinism.md): the rules pipeline code
  follows, and why
- [Reuse](../concepts/reuse.md): exactly when a step is reused
- [Python API](../reference/python-api.md): every option of `mk.step`,
  `mk.pipeline` and `ctx`
