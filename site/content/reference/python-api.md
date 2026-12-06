# Python API: `mk.*`

Everything the SDK offers, by name. `import moksha as mk`. The SDK needs
Python 3.12 or later and nothing outside the standard library.

| Name | What it is |
|---|---|
| [`mk.pipeline`](#mkpipeline) | Decorator: a pipeline |
| [`mk.step`](#mkstep) | Decorator: a step |
| [`mk.defaults`](#mkdefaults) | Settings for every step of a module or package |
| [`mk.output`](#mkoutput) | The running step's output directory, meta and stats |
| [`mk.dbt.project`](#mkdbtproject) | A dbt project's models as steps, and a pipeline that builds them |
| [`mk.branch`](#mkbranch) | The running step's branch, `None` on main |
| [`mk.Dataset`](#mkdataset) | A dataset a step writes |
| [`mk.Keep`](#mkkeep) | A dataset's retention |
| [`mk.DataVersion`](#mkdataversion) | A saved version of a dataset |
| [`mk.Retry`](#mkretry) | A step's retry policy |
| [`mk.Schedule`](#mkschedule), [`mk.Interval`](#mkinterval) | When a pipeline runs on its own, and the interval a run covers |
| [`mk.Subscription`](#mksubscription) | Start a pipeline when new data lands |
| [`mk.register_codec`](#mkregister_codec) | Store another type of dataframe as a data version |
| [`mk.Client`](#mkclient) | A small client for the server's API |
| [Exceptions](#exceptions) | `StepFailed`, `NonRetryable`, `RunFailed`, `SignalTimeout`, `NondeterminismError`, `Blocked`, `ConnectError` |
| [`ctx`](ctx.md) | What a pipeline gets: its own page |

## `mk.pipeline`

```python
@mk.pipeline
@mk.pipeline(name=None, title=None, group=None, queue=None, max_parallel=None,
             schedule=None, subscribe=None)
```

Marks a function as a pipeline, called as `fn(ctx, **inputs)`.
[Pipelines and runs](../concepts/pipelines.md)

| Parameter | Type | Meaning |
|---|---|---|
| `name` | `str` | Its name in the CLI and API. Default: the function's name |
| `title` | `str` | What the web UI calls it. Default: the docstring's first line, else the name |
| `group` | `str` | The group the web UI lists it in. For people only |
| `queue` | `str` | The queue its run tasks go to. Default `default` |
| `max_parallel` | `int` | Most of one run's steps queued or running at once |
| `schedule` | `Schedule` or cron `str` | Start it on a schedule. The function must take an `interval` input |
| `subscribe` | `Subscription`, a name, or a list | Start it when new versions land. The function must take a `versions` input |

## `mk.step`

```python
@mk.step
@mk.step(name=None, reuse=None, output=None, version=None, deps=(),
         timeout=None, retry=None, queue=None)
```

Marks a function as a step: one unit of real work, run on a worker. The
function stays callable as is, for tests. [Steps](../concepts/steps.md)

| Parameter | Type | Meaning |
|---|---|---|
| `name` | `str` | Default: the function's name |
| `reuse` | `bool`, `str`, `timedelta` | `True`: reused when code, inputs and arguments match. `"1h"` or a `timedelta`: only results up to that age. `False`: never, on purpose. Not given: runs every time ([Reuse](../concepts/reuse.md)) |
| `output` | `Dataset` | What it writes becomes a version of this dataset. Its `partition` must be one of the step's arguments |
| `version` | `str` | Pin the code version instead of computing it |
| `deps` | list of `str` | Files (relative to the project root) its code version covers |
| `timeout` | seconds, `"10m"`, `timedelta` | Longest one attempt may run |
| `retry` | `int` or `Retry` | An int is the number of retries after the first attempt |
| `queue` | `str` | The queue its tasks go to |

`timeout`, `retry` and `queue` not given come from the nearest
[`mk.defaults`](#mkdefaults). `memo=` is the old name of `reuse=`: it
still works, with a warning.

## `mk.sql`

```python
mk.sql(path, inputs=None, output=None, name=None, reuse=True, deps=(),
       timeout=None, retry=None, queue=None)
```

A step that runs the SQL query in `path` (relative to the project root) on
DuckDB in the worker and writes the result as Parquet into a data version.
Returns the step; pipelines call it by keyword. [SQL steps](../concepts/sql.md)

| Parameter | Type | Meaning |
|---|---|---|
| `path` | `str` | The SQL file: `{{ input("name") }}`, `{{ partition }}` and `{{ argument }}` in it |
| `inputs` | `dict[str, Dataset \| None]` | What each `input(...)` reads: a dataset's latest data version (of the same partition), or `None`: passed by the pipeline |
| `output` | `Dataset` | Where the result goes; default: the implicit dataset `step:<name>` |
| `name` | `str` | Default: the file's name without `.sql` |
| `reuse` | as `mk.step` | Default `True` |
| `deps`, `timeout`, `retry`, `queue` | as `mk.step` | |

Called directly (in a test) it returns an `mk.SqlFrame`, which works like
a DuckDB relation (`.fetchall()`, `.df()`, `.pl()`, `.columns`).

## `mk.dbt.project`

```python
shop = mk.dbt.project(path, sources=None, name=None, target=None, profiles_dir=None,
                      compile="auto", reuse=True, max_parallel=None,
                      timeout=None, retry=None, queue=None)
```

The dbt project in `path` (relative to the project root) as steps: one
per model and seed, one per model's tests, and a pipeline, `shop.build`,
that runs them on DuckDB in the worker. [dbt projects](../concepts/dbt.md)

| Parameter | Type | Meaning |
|---|---|---|
| `sources` | `dict[str, Dataset \| str]` | Each source the models read (`"source_name.table"`) → the moksha dataset (unpartitioned) whose latest data version it is |
| `name` | `str` | Prefix of the pipeline's, steps' and datasets' names; default: the dbt project's name |
| `target`, `profiles_dir` | `str` | dbt's, for compiling; default: `profiles.yml` in the project, else `~/.dbt` |
| `compile` | `"auto" \| bool` | `"auto"`: `dbt compile` when `target/manifest.json` is older than the project; `True` always; `False` never |
| `reuse`, `timeout`, `retry`, `queue` | as `mk.step` | For every step; `reuse` defaults to `True` |
| `max_parallel` | `int` | How many steps of a layer run at once |

It returns an `mk.dbt.Project`:

| Attribute | Meaning |
|---|---|
| `build` | The pipeline: `ctx.run(shop.build, select="tag:daily", exclude="")` |
| `steps` | Model or seed name → its step; called directly with `inputs={name: data_version}`, it returns an `mk.SqlFrame` |
| `tests` | Model or seed name → its tests' step |
| `datasets` | Model or seed name → its `mk.Dataset` |
| `select(select, exclude)` | The models and seeds a selection picks, in build order |

## `mk.defaults`

```python
mk.defaults(timeout=None, retry=None, queue=None)
```

Settings for every step defined in the calling module, and in every
module under it when called from a package's `__init__.py`. A step's own
settings win, and a module's defaults win over its package's, setting by
setting. Call it once per module, at the top level.

```python
# shop/__init__.py
import moksha as mk
mk.defaults(timeout="10m", retry=3)
```

## `mk.output`

```python
mk.output() -> mk.Output
```

The running step's output. Only inside a step declared with `output=`.

| Attribute | Type | Meaning |
|---|---|---|
| `path` | `Path` | A local directory: write the version's files under it |
| `meta` | `dict` | Recorded on the version: a cursor, a watermark. Read back as `DataVersion.meta` |
| `stats` | `dict` | Recorded on the version: numbers about the data |

## `mk.branch`

```python
mk.branch() -> str | None
```

The running step's [branch](../concepts/branches.md) (`"pr-123"`), or
`None` on main and outside a step. For a step that writes outside
moksha: to a schema per branch, or not at all on a branch.

## `mk.Dataset`

```python
mk.Dataset(name, partition=None, keep=None)
```

A named table or set of files that gets a new version each time a step
writes it. [Datasets](../concepts/datasets.md)

| Field | Type | Meaning |
|---|---|---|
| `name` | `str` | `"raw.orders"` |
| `partition` | `str` | The step argument whose value is the partition (`"day"`) |
| `keep` | `Keep` | Its retention. Default: every version stays |

## `mk.Keep`

```python
mk.Keep(versions=None, age=None)
```

A dataset's retention. Per partition the latest version always stays, and
so do the newest `versions` and those younger than `age` (seconds or a
`timedelta`). Give one or both. The rest expire: their data is deleted,
their record and lineage stay.
[Retention](../concepts/datasets.md#retention-mkkeep)

```python
mk.Keep(versions=3)
mk.Keep(age=timedelta(days=30))
mk.Keep(versions=3, age=timedelta(days=30))
```

## `mk.DataVersion`

A saved, never-changing version of a dataset. A handle: it points to the
data, it never holds it. `ctx.step` returns one for a step with an output
(or one that returned a dataframe); `ctx.latest_version` returns one.

| Attribute | Meaning |
|---|---|
| `id` | The version's ID |
| `dataset`, `partition` | Where it belongs |
| `result` | What the step that wrote it returned |
| `reused` | `True` if the step was reused rather than run |
| `meta`, `stats` | What the step put in `mk.output().meta` / `.stats` (from `ctx.latest_version`) |

Inside a step that got it as an argument:

| Method | Returns |
|---|---|
| `files()` | Every file, as local paths, in path order |
| `path(name)` | One file by its path within the version |
| `load(as_=None)` | The dataframe it holds, as `as_` (`pl.LazyFrame`, `pd.DataFrame`, …) or as written |
| `manifest()` | Its manifest: data prefix and files (path, size, sha256) |

## `mk.Retry`

```python
mk.Retry(limit, backoff="fixed", initial=1.0, max=None)
```

| Field | Meaning |
|---|---|
| `limit` | Retries after the first attempt |
| `backoff` | `"fixed"` or `"exponential"` |
| `initial` | Seconds before the first retry |
| `max` | Longest wait between retries, in seconds |

## `mk.Schedule`

```python
mk.Schedule(cron, interval="cron", timezone="", catch_up="latest")
```

| Field | Meaning |
|---|---|
| `cron` | 5-field cron: `minute hour day month weekday` |
| `interval` | `"hourly"`, `"daily"`, `"weekly"`, `"monthly"` (the previous full period) or `"cron"` (previous tick to this one) |
| `timezone` | IANA zone for the cron and the intervals' days. Default UTC |
| `catch_up` | Runs missed while no server ran: `"latest"`, `"all"` or `"skip"` |

[Schedules](../concepts/schedules.md)

## `mk.Interval`

The data interval a scheduled run covers, `[start, end)`: two
timezone-aware `datetime`s, `start` and `end`.

## `mk.Subscription`

```python
mk.Subscription(datasets, debounce=0, max_wait=None, max_batch=100)
```

| Field | Meaning |
|---|---|
| `datasets` | A name, a `Dataset`, or a list of them |
| `debounce` | Seconds (or `timedelta`) with no new version before a batch starts |
| `max_wait` | Longest the first version of a batch waits. Default `10 × debounce` |
| `max_batch` | Most versions in one batch |

[Subscriptions](../concepts/subscriptions.md)

## `mk.register_codec`

```python
mk.register_codec(name, types, write, read, describe=None)
```

Teach the SDK to store another type as a data version.
`write(value, file)` writes it as Parquet; `read(file, cls)` loads it
(`cls` is the annotated type or `None`); `describe(value)` returns extra
fields for the result. Later registrations win. Built in: pandas,
Polars, Arrow, and DuckDB relations (`duckdb.DuckDBPyRelation`).
[Dataframes](../concepts/dataframes.md#other-types-mkregister_codec)

## `mk.Client`

```python
client = mk.Client("http://127.0.0.1:7070")
run_id = client.start_run("daily", {"day": "2026-10-24"})
client.start_run("daily", {"day": "2026-10-24"}, branch="pr-123")   # on a branch
client.get_run(run_id)                          # the run, as a dict
client.signal_run(run_id, "approve", {"by": "ana"})
```

A small client for the server's API, standard library only. Errors raise
`mk.ConnectError` with a `code` (`not_found`, `invalid_argument`,
`unavailable`, …) and a `message`.

## Exceptions

| Exception | Raised |
|---|---|
| `mk.StepFailed` | In a pipeline, by `ctx.step` or `ctx.gather`, when a step failed after its retries. Has `step`, `reason`, `message` |
| `mk.NonRetryable` | By your step, for a failure that would repeat: the step fails without retries |
| `mk.RunFailed` | By `ctx.run` / `ctx.start_run` when the other run failed, was cancelled or couldn't start. Has `name`, `run_id`, `status`, `reason`, `message` |
| `mk.SignalTimeout` | By `ctx.wait_signal` when its timeout passed. Has `name`, `timeout` |
| `mk.NondeterminismError` | When pipeline code reads the clock or randomness ([Determinism](../concepts/determinism.md)) |
| `mk.Blocked` | By `ctx`, to stop a replay that reached a call with no result. A `BaseException`: never catch it |
| `mk.ConnectError` | By `mk.Client`, for an error answer from the server |
