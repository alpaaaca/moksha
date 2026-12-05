# What is moksha?

moksha is a durable execution engine for data. You write pipelines as
plain Python functions; moksha runs them to completion through crashes,
deploys and long waits, keeps every output as an immutable, versioned
dataset, and on a rerun or a backfill skips every step whose code and
inputs didn't change.

The server is one Go binary: no database server, no message broker, no
scheduler fleet. Your code runs in workers, in your own environment.

```python
import moksha as mk

@mk.step(output=mk.Dataset("raw.orders", partition="day"))
def extract_orders(day: str) -> dict:
    (mk.output().path / "orders.csv").write_text(fetch_orders(day))
    return {"rows": 6}

@mk.step(reuse=True, output=mk.Dataset("mart.daily_revenue", partition="day"))
def daily_revenue(orders: mk.DataVersion, day: str) -> dict: ...

@mk.pipeline
def daily(ctx, day: str):
    orders = ctx.step(extract_orders, day)
    return ctx.step(daily_revenue, orders, day).id
```

## The ideas in one page

**A pipeline is code.** There is no DAG to declare. A pipeline is a
function that calls steps with `ctx.step(...)`, in plain Python: `if`,
`for`, `try`, helper functions. The order of the calls is the graph.
[Pipelines and runs](../concepts/pipelines.md)

**A step is where the work happens.** A step is a function decorated
with `@mk.step`: a query, an API call, a computation. It runs on a worker,
is retried by policy, and what it prints and logs is kept with it.
[Steps](../concepts/steps.md)

**Every output is a data version.** A step with an `output=` dataset
writes files (or returns a dataframe); when it succeeds they are saved as
a new version of that dataset, never changed afterwards. moksha records
which versions went into each step, so it knows the lineage of every
output. [Datasets and data versions](../concepts/datasets.md)

**What didn't change isn't recomputed.** A step marked `reuse=True` that
comes again with the same code, the same input versions and the same
arguments doesn't run: the version it made before stands in. A backfill
of a year after a fix runs only the steps the fix touched.
[Reuse](../concepts/reuse.md)

**Runs are durable.** A run's history is recorded by the server. When
something happens (a step finishes, a timer fires, a signal comes), a
worker replays the pipeline function from the top against that history
until it reaches something new. A run can stop anywhere, for a crash, a
deploy or a week-long wait, and pick up where it left off.
[Determinism](../concepts/determinism.md)

## How moksha compares

If you know Airflow or Dagster: there is no DAG file, no operator, no
scheduler process, metadata database or broker to run next to it. A run
is closer to a durable workflow (as in Temporal), and a step's output is
closer to an asset with versions, with the server keeping the catalog of
both.

| You want to… | In moksha |
|---|---|
| Define a DAG of tasks | Write a pipeline function that calls steps |
| Pass data between tasks | Return values (JSON) or data versions from steps |
| Run on a cron | `@mk.pipeline(schedule=mk.Schedule("0 3 * * *"))` |
| Run when upstream data lands | `@mk.pipeline(subscribe=mk.Subscription("raw.orders"))` |
| Wait for a human approval | `ctx.wait_signal("approve")` |
| Map over a list in parallel | `ctx.step_async` and `ctx.gather` |
| Backfill a date range | `moksha replay daily --param day=2026-01-01..2026-03-31` |
| Clear and rerun bad data | `moksha data invalidate <version>`, then rerun |

## Status

moksha is young. It runs with one server (no failover yet), Python
workers, and no authentication on its API yet: keep it on a network you
trust.
