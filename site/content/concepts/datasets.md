# Datasets and data versions

A **dataset** is a named table or set of files: `raw.orders`,
`mart.daily_revenue`. Each time a step writes it, it gets a new **data
version**: the files that step wrote, saved and never changed afterwards.

```python
orders = mk.Dataset("raw.orders", partition="day", keep=mk.Keep(versions=7))

@mk.step(output=orders)
def extract(day: str) -> dict:
    out = mk.output()
    (out.path / "orders.csv").write_text(fetch_orders(day))
    out.meta["max_ts"] = f"{day}T23:59:00Z"
    return {"rows": 6}
```

## Writing an output

A step declares its dataset with `output=`. While it runs,
`mk.output()` is that attempt's staging area:

- `out.path` is a local directory: write any files under it.
- `out.meta` is a dict recorded on the version: a cursor, a watermark,
  whatever a later run needs to know.
- `out.stats` likewise, for numbers about the data (row counts).

When the step returns, the files are hashed and the version is
**committed**, exactly once, even if the step was retried or its worker
died mid-way. A failed attempt leaves nothing behind. Readers only ever
see complete versions.

A step can instead **return a dataframe** (pandas, Polars or Arrow): it is
written as Parquet into the version for you ([Dataframes](dataframes.md)).

## Partitions

`partition="day"` names a step argument whose value is the
**partition**: each day has its own line of versions. `extract("2026-10-01")`
and `extract("2026-10-02")` write different partitions of `raw.orders`;
running `extract("2026-10-01")` again makes a newer version of the same
one.

Without `partition`, a dataset is one line of versions.

## Data versions

`ctx.step` on a step with an output returns a `mk.DataVersion`: a handle,
never the data. It has the version's `id`, `dataset`, `partition`, the
step's `result`, and `reused` (whether it was [reused](reuse.md)).

Pass it to another step, and that step reads it:

```python
@mk.step(reuse=True, output=revenue)
def totals(orders: mk.DataVersion, day: str) -> dict:
    for f in orders.files():                  # every file, as local paths
        ...
    csv = orders.path("orders.csv")           # one file
    df = orders.load(pl.DataFrame)            # a dataframe it holds
```

Passing a version to a step records **lineage**: `totals`' version was
built from that version of `raw.orders`. `moksha data <id>` shows a
version's lineage both ways.

On a worker on another machine, `files()`, `path()` and `load()` download
what they read first, checked against the version's manifest. Step code
is the same either way.

## Declaring datasets once

Declare each dataset in one module and import it everywhere, so its name,
partition and retention are said once and a typo fails at import:

```python
# shop/datasets.py
import moksha as mk
orders = mk.Dataset("raw.orders", partition="day")
revenue = mk.Dataset("mart.revenue", partition="day")
```

## Reading the latest version

A pipeline can ask for the newest saved version of a partition:

```python
last = ctx.latest_version(datasets.orders, partition=day)   # or None
cursor = last.meta["max_ts"] if last else None
```

The answer is recorded in the run's history, so every replay sees the
same one. This is how incremental loads keep a cursor: write it in
`out.meta`, read it back next time.

## Retention: `mk.Keep`

By default every version stays. `keep=` sets a dataset's retention:

```python
mk.Dataset("raw.events", partition="hour",
           keep=mk.Keep(versions=3, age=timedelta(days=30)))
```

Per partition, the **latest version always stays**, and so do the newest
`versions` and those younger than `age` (seconds or a `timedelta`); give
one or both. The rest **expire**: their files are deleted, their record
and lineage stay. Nothing an open run may still read expires.

The server expires versions every hour; `moksha gc` does it now
(`--dry-run` shows what would go). An expired version is never reused:
a run that needs it runs its step again.

## Invalid data and stale data

- **Invalid**: when a version turns out to be wrong (a truncated export),
  `moksha data invalidate <id> --reason "..."` marks it and everything
  built from it invalid. Invalid versions are never reused or read; the
  command prints the runs to start again, and only the invalid steps run.
- **Stale**: `moksha stale` lists partitions whose latest version is out
  of date, because one of its inputs has a newer version with other
  content or the step that wrote it has new code. It prints the runs that
  bring them up to date.

The web UI's **Data** page, apart from any group, shows the same: every
dataset with its state (invalid, stale, fresh, or nothing built yet), the
ones that need something first. A dataset's page draws what it depends
on and what depends on it, all the way up and down, as lineage recorded
it, each dataset coloured by its state; below, its partitions, why each
is out of date and the run that refreshes it. `moksha data` shows one
version, its files and its lineage.

## The catalog

The server keeps every dataset, version and lineage edge in its
**catalog**:

```bash
moksha datasets                            # every dataset
moksha versions mart.revenue               # its partitions, each with its latest version
moksha versions mart.revenue --partition 2026-10-01   # that partition's versions
moksha data 01JF...                        # one version: files, the run that wrote it, lineage
```
